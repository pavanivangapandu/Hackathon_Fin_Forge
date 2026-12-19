import crypto from 'node:crypto';
import type { Request } from 'express';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { checkpointDatabase, db, recordBiometricAudit, recordLoginActivity } from './db.ts';

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

export function resolveWebAuthnContext(req: Request): { rpID: string; origin: string; expectedOrigins: string[] } {
  const candidates = new Set<string>();
  const headerOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  let originHost = '';
  if (headerOrigin.startsWith('http://') || headerOrigin.startsWith('https://')) {
    try {
      const parsedOrigin = new URL(headerOrigin);
      candidates.add(parsedOrigin.origin);
      originHost = parsedOrigin.hostname.toLowerCase();
    } catch {
      // ignore malformed origin header
    }
  }

  const rawForwardedHost = req.headers['x-forwarded-host'];
  const forwardedHost = Array.isArray(rawForwardedHost) ? rawForwardedHost[0] : rawForwardedHost;
  const hostHeader = (forwardedHost || req.headers.host || 'localhost:3000').split(',')[0].trim();
  const headerRpId = hostHeader.split(':')[0].toLowerCase() || 'localhost';

  // Prefer the browser's actual Origin hostname for rpID so proxy host mismatches never cause WebAuthn SecurityError.
  const rpID = originHost || headerRpId;

  const rawProto = req.headers['x-forwarded-proto'];
  const proto = (Array.isArray(rawProto) ? rawProto[0] : rawProto || req.protocol || 'http')
    .split(',')[0]
    .trim();
  const derivedOrigin = `${proto}://${hostHeader}`;
  candidates.add(derivedOrigin);

  if (process.env.APP_URL) {
    try {
      const appUrl = new URL(process.env.APP_URL);
      if (appUrl.hostname.toLowerCase() === rpID) {
        candidates.add(appUrl.origin);
      }
    } catch {
      // ignore invalid APP_URL
    }
  }

  const expectedOrigins = Array.from(candidates);
  const origin =
    headerOrigin && (headerOrigin.startsWith('http://') || headerOrigin.startsWith('https://'))
      ? headerOrigin
      : derivedOrigin;

  return { rpID, origin, expectedOrigins };
}

function purgeExpiredChallenges() {
  const nowIso = new Date().toISOString();
  db.prepare('DELETE FROM webauthn_challenges WHERE expires_at < ? OR used = 1').run(nowIso);
  db.prepare('DELETE FROM webauthn_login_challenges WHERE expires_at < ? OR used = 1').run(nowIso);
}

export async function createRegistrationChallenge(req: Request, user: { id: string; email: string; fullName: string }) {
  purgeExpiredChallenges();
  const { rpID, origin, expectedOrigins } = resolveWebAuthnContext(req);

  const existingCreds = db
    .prepare('SELECT id, transports_json FROM webauthn_credentials WHERE user_id = ? AND revoked = 0')
    .all(user.id) as Array<{ id: string; transports_json: string }>;

  const excludeCredentials = existingCreds.map((c) => ({
    id: c.id,
    transports: JSON.parse(c.transports_json || '[]') as AuthenticatorTransport[],
  }));

  const options = await generateRegistrationOptions({
    rpName: 'FinTrust Smart Lending',
    rpID,
    userName: user.email,
    userID: new TextEncoder().encode(user.id),
    userDisplayName: user.fullName,
    attestationType: 'none',
    excludeCredentials,
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'preferred',
    },
  });

  const challengeId = `WCH-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
  const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();

  db.prepare(
    `INSERT INTO webauthn_challenges (id, user_id, challenge, purpose, rp_id, origin, expires_at, used)
     VALUES (?, ?, ?, 'register', ?, ?, ?, 0)`
  ).run(challengeId, user.id, options.challenge, rpID, JSON.stringify(expectedOrigins), expiresAt);

  return { options, challengeId, rpID, origin };
}

function parseExpectedOrigins(rawOriginField: string): string | string[] {
  try {
    const parsed = JSON.parse(rawOriginField);
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    // Plain origin string fallback
  }
  return rawOriginField;
}

export async function completeRegistrationVerification(params: {
  user: { id: string; email: string; fullName: string };
  response: RegistrationResponseJSON;
  challengeId?: string;
  consentAccepted: boolean;
  deviceLabel?: string;
}) {
  if (!params.consentAccepted) {
    throw new Error('Explicit user consent is required before registering a WebAuthn biometric passkey.');
  }

  const nowIso = new Date().toISOString();
  const challengeRow = params.challengeId
    ? (db
        .prepare(
          `SELECT * FROM webauthn_challenges
           WHERE id = ? AND user_id = ? AND purpose = 'register' AND used = 0 AND expires_at >= ?`
        )
        .get(params.challengeId, params.user.id, nowIso) as any)
    : (db
        .prepare(
          `SELECT * FROM webauthn_challenges
           WHERE user_id = ? AND purpose = 'register' AND used = 0 AND expires_at >= ?
           ORDER BY expires_at DESC LIMIT 1`
        )
        .get(params.user.id, nowIso) as any);

  if (!challengeRow) {
    recordBiometricAudit({
      userId: params.user.id,
      eventType: 'PASSKEY_REG_CHALLENGE_INVALID',
      details: 'Registration challenge expired, missing, or already consumed.',
    });
    throw new Error('Registration challenge is missing or expired. Please start registration again.');
  }

  // Consume challenge immediately to prevent replay
  db.prepare('UPDATE webauthn_challenges SET used = 1 WHERE id = ?').run(challengeRow.id);

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: params.response,
      expectedChallenge: challengeRow.challenge,
      expectedOrigin: parseExpectedOrigins(challengeRow.origin),
      expectedRPID: challengeRow.rp_id,
      requireUserVerification: false,
    });
  } catch (err: any) {
    recordBiometricAudit({
      userId: params.user.id,
      eventType: 'PASSKEY_REG_FAILED',
      details: err?.message || 'Cryptographic attestation verification failed.',
    });
    throw new Error(err?.message || 'Passkey attestation verification failed.');
  }

  if (!verification.verified || !verification.registrationInfo) {
    recordBiometricAudit({
      userId: params.user.id,
      eventType: 'PASSKEY_REG_FAILED',
      details: 'verifyRegistrationResponse returned verified=false.',
    });
    throw new Error('Passkey registration could not be cryptographically verified.');
  }

  const { credential, aaguid, fmt, userVerified, credentialDeviceType } = verification.registrationInfo;
  const publicKeyB64 = Buffer.from(credential.publicKey).toString('base64url');
  const transportsJson = JSON.stringify(credential.transports || []);
  const verificationMode = userVerified ? 'Biometric / Device PIN (UV)' : 'Presence Verified';
  const label = (params.deviceLabel || `FIDO2 Passkey (${credentialDeviceType})`).trim().slice(0, 100);
  const deviceStatusText = `${label} · ${verificationMode} (${fmt})`;

  const existingCred = db.prepare('SELECT id FROM webauthn_credentials WHERE id = ?').get(credential.id);
  if (existingCred) {
    db.prepare(
      `UPDATE webauthn_credentials
       SET user_id = ?, public_key_b64 = ?, counter = ?, transports_json = ?, device_label = ?, rp_id = ?, aaguid = ?, user_verified = ?, device_type = ?, revoked = 0
       WHERE id = ?`
    ).run(
      params.user.id,
      publicKeyB64,
      credential.counter,
      transportsJson,
      label,
      challengeRow.rp_id,
      aaguid,
      userVerified ? 1 : 0,
      credentialDeviceType,
      credential.id
    );
  } else {
    db.prepare(
      `INSERT INTO webauthn_credentials (
        id, user_id, public_key_b64, counter, transports_json, device_label, rp_id, aaguid, user_verified, device_type, created_at, last_used_at, revoked
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0)`
    ).run(
      credential.id,
      params.user.id,
      publicKeyB64,
      credential.counter,
      transportsJson,
      label,
      challengeRow.rp_id,
      aaguid,
      userVerified ? 1 : 0,
      credentialDeviceType,
      nowIso
    );
  }

  // Update KYC/user biometric flags (stores only credential ID & public key, NEVER raw biometric data)
  const existingKyc = db.prepare('SELECT user_id FROM identity_verifications WHERE user_id = ?').get(params.user.id);
  if (existingKyc) {
    db.prepare(
      `UPDATE identity_verifications
       SET biometric_enabled = 1, biometric_credential_id = ?, biometric_device_status = ?, updated_at = ?
       WHERE user_id = ?`
    ).run(credential.id, deviceStatusText, nowIso, params.user.id);
  } else {
    db.prepare(
      `INSERT INTO identity_verifications (
        user_id, identity_status, biometric_enabled, biometric_credential_id, biometric_device_status, updated_at
      ) VALUES (?, 'Not Started', 1, ?, ?, ?)`
    ).run(params.user.id, credential.id, deviceStatusText, nowIso);
  }

  db.prepare(`UPDATE users SET biometric_status = 'Enabled', updated_at = ? WHERE id = ?`).run(nowIso, params.user.id);

  recordBiometricAudit({
    userId: params.user.id,
    credentialId: credential.id,
    eventType: 'PASSKEY_REGISTERED',
    details: `FIDO2 WebAuthn public-key credential enrolled (fmt=${fmt}, uv=${userVerified}, type=${credentialDeviceType}, device=${label}).`,
  });
  recordLoginActivity(params.user.id, 'WebAuthn Passkey Enrollment', deviceStatusText, 'Success');
  checkpointDatabase('PASSIVE');

  return {
    verified: true,
    userVerified,
    verificationMode,
    credential: {
      id: credential.id,
      deviceLabel: label,
      rpId: challengeRow.rp_id,
      aaguid,
      transports: credential.transports || [],
      counter: credential.counter,
      userVerified,
      deviceType: credentialDeviceType,
      createdAt: nowIso,
    },
  };
}

export async function createAuthenticationChallenge(params: {
  req: Request;
  userId?: string;
  email?: string;
  purpose: 'auth' | 'login';
}) {
  purgeExpiredChallenges();
  const { rpID, origin, expectedOrigins } = resolveWebAuthnContext(params.req);

  let targetUserId = params.userId;
  if (!targetUserId && params.email) {
    const uRow = db
      .prepare('SELECT id FROM users WHERE email = ?')
      .get(params.email.trim().toLowerCase()) as { id: string } | undefined;
    if (!uRow) {
      throw new Error('No account found matching that email address.');
    }
    targetUserId = uRow.id;
  }

  let allowCredentials: Array<{ id: string; transports?: AuthenticatorTransport[] }> | undefined;
  if (targetUserId) {
    const creds = db
      .prepare('SELECT id, transports_json FROM webauthn_credentials WHERE user_id = ? AND revoked = 0')
      .all(targetUserId) as Array<{ id: string; transports_json: string }>;

    if (creds.length === 0) {
      throw new Error('No active biometric passkeys enrolled for this account. Register a passkey first.');
    }
    allowCredentials = creds.map((c) => ({
      id: c.id,
      transports: JSON.parse(c.transports_json || '[]') as AuthenticatorTransport[],
    }));
  }

  const options = await generateAuthenticationOptions({
    rpID,
    allowCredentials,
    userVerification: 'preferred',
  });

  const challengeId = `WCA-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
  const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();

  if (targetUserId) {
    db.prepare(
      `INSERT INTO webauthn_challenges (id, user_id, challenge, purpose, rp_id, origin, expires_at, used)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)`
    ).run(challengeId, targetUserId, options.challenge, params.purpose, rpID, JSON.stringify(expectedOrigins), expiresAt);
  } else {
    db.prepare(
      `INSERT INTO webauthn_login_challenges (id, challenge, purpose, rp_id, origin, expires_at, used, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(challengeId, options.challenge, params.purpose, rpID, JSON.stringify(expectedOrigins), expiresAt, new Date().toISOString());
  }

  return { options, challengeId, rpID, origin };
}

export async function completeAuthenticationVerification(params: {
  response: AuthenticationResponseJSON;
  challengeId?: string;
  expectedUserId?: string;
  purpose: 'auth' | 'login';
}) {
  const nowIso = new Date().toISOString();
  const credRow = db
    .prepare('SELECT * FROM webauthn_credentials WHERE id = ? AND revoked = 0')
    .get(params.response.id) as any;

  if (!credRow) {
    if (params.expectedUserId) {
      recordBiometricAudit({
        userId: params.expectedUserId,
        credentialId: params.response.id,
        eventType: 'AUTH_UNKNOWN_CREDENTIAL',
        details: 'Attempted WebAuthn authentication with an unregistered or revoked credential.',
      });
    }
    throw new Error('Passkey not recognized or has been revoked.');
  }

  if (params.expectedUserId && credRow.user_id !== params.expectedUserId) {
    recordBiometricAudit({
      userId: params.expectedUserId,
      credentialId: credRow.id,
      eventType: 'AUTH_USER_MISMATCH',
      details: 'Credential does not belong to the authenticated user.',
    });
    throw new Error('Passkey does not belong to the authenticated user.');
  }

  let expectedChallenge: string | null = null;
  let expectedOrigin: string | string[] | null = null;
  let expectedRPID: string | null = null;

  const loginChRow = params.challengeId
    ? (db
        .prepare(
          `SELECT * FROM webauthn_login_challenges
           WHERE id = ? AND purpose = ? AND used = 0 AND expires_at >= ?`
        )
        .get(params.challengeId, params.purpose, nowIso) as any)
    : undefined;

  if (loginChRow) {
    db.prepare('UPDATE webauthn_login_challenges SET used = 1 WHERE id = ?').run(loginChRow.id);
    expectedChallenge = loginChRow.challenge;
    expectedOrigin = parseExpectedOrigins(loginChRow.origin);
    expectedRPID = loginChRow.rp_id;
  } else {
    const chRow = params.challengeId
      ? (db
          .prepare(
            `SELECT * FROM webauthn_challenges
             WHERE id = ? AND user_id = ? AND purpose = ? AND used = 0 AND expires_at >= ?`
          )
          .get(params.challengeId, credRow.user_id, params.purpose, nowIso) as any)
      : (db
          .prepare(
            `SELECT * FROM webauthn_challenges
             WHERE user_id = ? AND purpose = ? AND used = 0 AND expires_at >= ?
             ORDER BY expires_at DESC LIMIT 1`
          )
          .get(credRow.user_id, params.purpose, nowIso) as any);

    if (chRow) {
      db.prepare('UPDATE webauthn_challenges SET used = 1 WHERE id = ?').run(chRow.id);
      expectedChallenge = chRow.challenge;
      expectedOrigin = parseExpectedOrigins(chRow.origin);
      expectedRPID = chRow.rp_id;
    }
  }

  if (!expectedChallenge || !expectedOrigin || !expectedRPID) {
    recordBiometricAudit({
      userId: credRow.user_id,
      credentialId: credRow.id,
      eventType: 'AUTH_CHALLENGE_EXPIRED',
      details: 'Authentication challenge expired, missing, or replayed.',
    });
    throw new Error('Biometric authentication challenge expired or already used. Please try again.');
  }

  const publicKeyBytes = new Uint8Array(Buffer.from(credRow.public_key_b64, 'base64url'));
  const transports = JSON.parse(credRow.transports_json || '[]') as AuthenticatorTransport[];

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: params.response,
      expectedChallenge,
      expectedOrigin,
      expectedRPID,
      credential: {
        id: credRow.id,
        publicKey: publicKeyBytes,
        counter: Number(credRow.counter || 0),
        transports,
      },
      requireUserVerification: false,
    });
  } catch (err: any) {
    recordBiometricAudit({
      userId: credRow.user_id,
      credentialId: credRow.id,
      eventType: 'AUTH_FAILED',
      details: err?.message || 'Cryptographic assertion signature check failed.',
    });
    recordLoginActivity(
      credRow.user_id,
      params.purpose === 'login' ? 'WebAuthn Passkey Sign In' : 'WebAuthn Biometric Verification',
      credRow.device_label || 'FIDO2 Passkey',
      'Failed'
    );
    throw new Error(err?.message || 'Biometric signature verification failed.');
  }

  if (!verification.verified) {
    recordBiometricAudit({
      userId: credRow.user_id,
      credentialId: credRow.id,
      eventType: 'AUTH_FAILED',
      details: 'verifyAuthenticationResponse returned verified=false.',
    });
    throw new Error('Biometric signature could not be verified.');
  }

  const { newCounter, userVerified } = verification.authenticationInfo;
  const verificationMode = userVerified ? 'Biometric / Device PIN (UV)' : 'Presence Verified';

  db.prepare('UPDATE webauthn_credentials SET counter = ?, user_verified = ?, last_used_at = ? WHERE id = ?').run(
    newCounter,
    userVerified ? 1 : 0,
    nowIso,
    credRow.id
  );

  recordBiometricAudit({
    userId: credRow.user_id,
    credentialId: credRow.id,
    eventType: 'AUTH_VERIFIED',
    details: `FIDO2 assertion verified (counter=${newCounter}, uv=${userVerified}, mode=${verificationMode}, rpId=${expectedRPID}).`,
  });
  recordLoginActivity(
    credRow.user_id,
    params.purpose === 'login' ? 'WebAuthn Passkey Sign In' : 'WebAuthn Biometric Verification',
    credRow.device_label || 'FIDO2 Passkey',
    'Success'
  );

  return {
    verified: true,
    userId: credRow.user_id as string,
    credentialId: credRow.id as string,
    newCounter,
    userVerified,
    verificationMode,
    verifiedAt: nowIso,
  };
}

export function listUserPasskeys(userId: string) {
  const rows = db
    .prepare(
      `SELECT id, device_label, rp_id, aaguid, transports_json, counter, user_verified, device_type, created_at, last_used_at, revoked
       FROM webauthn_credentials WHERE user_id = ? ORDER BY created_at DESC`
    )
    .all(userId) as any[];

  return rows.map((r) => ({
    id: r.id,
    deviceLabel: r.device_label,
    rpId: r.rp_id,
    aaguid: r.aaguid,
    transports: JSON.parse(r.transports_json || '[]'),
    counter: r.counter,
    userVerified: Boolean(r.user_verified),
    deviceType: r.device_type || '',
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
    revoked: Boolean(r.revoked),
  }));
}

export function revokeUserPasskey(userId: string, credentialId: string) {
  const row = db
    .prepare('SELECT id FROM webauthn_credentials WHERE id = ? AND user_id = ?')
    .get(credentialId, userId) as any;
  if (!row) {
    return false;
  }

  const nowIso = new Date().toISOString();
  db.prepare('UPDATE webauthn_credentials SET revoked = 1 WHERE id = ? AND user_id = ?').run(credentialId, userId);

  const remaining = db
    .prepare('SELECT COUNT(*) as cnt FROM webauthn_credentials WHERE user_id = ? AND revoked = 0')
    .get(userId) as { cnt: number };

  if (remaining.cnt === 0) {
    const kycRow = db.prepare('SELECT alternative_pin_verified FROM identity_verifications WHERE user_id = ?').get(userId) as any;
    const altActive = Boolean(kycRow?.alternative_pin_verified);
    if (!altActive) {
      db.prepare(`UPDATE users SET biometric_status = 'Not Enabled', updated_at = ? WHERE id = ?`).run(nowIso, userId);
      db.prepare(
        `UPDATE identity_verifications SET biometric_enabled = 0, biometric_credential_id = '', biometric_device_status = 'Passkey Revoked', updated_at = ? WHERE user_id = ?`
      ).run(nowIso, userId);
    } else {
      db.prepare(
        `UPDATE identity_verifications SET biometric_credential_id = '', biometric_device_status = 'Backup Passcode MFA Active', updated_at = ? WHERE user_id = ?`
      ).run(nowIso, userId);
    }
  }

  recordBiometricAudit({
    userId,
    credentialId,
    eventType: 'PASSKEY_REVOKED',
    details: 'User revoked biometric passkey credential.',
  });
  checkpointDatabase('PASSIVE');

  return true;
}
