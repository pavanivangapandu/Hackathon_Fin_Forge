import crypto from 'node:crypto';
import { Wallet, verifyMessage } from 'ethers';

export type UserRole = 'borrower' | 'lender' | 'admin' | 'auditor';

export interface VerifiableCredential {
  '@context': string[];
  type: string[];
  id: string;
  issuer: string;
  issuanceDate: string;
  credentialSubject: {
    id: string;
    fullName: string;
    email: string;
    role: UserRole;
    walletAddress: string;
    kycTier: string;
  };
  proof: {
    type: string;
    created: string;
    verificationMethod: string;
    proofPurpose: string;
    signature: string;
  };
}

// Ephemeral in-memory fallback secret if JWT_SECRET is not provided in environment
const RUNTIME_JWT_SECRET = process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16
  ? process.env.JWT_SECRET.trim()
  : crypto.randomBytes(32).toString('hex');

// Deterministic FinTrust Authority signer derived from a runtime seed for VC signing
const AUTHORITY_PRIVATE_KEY = crypto
  .createHash('sha256')
  .update(`fintrust-authority-${RUNTIME_JWT_SECRET}`)
  .digest('hex');

const authorityWallet = new Wallet(`0x${AUTHORITY_PRIVATE_KEY}`);
export const AUTHORITY_DID = `did:fintrust:authority:${authorityWallet.address.toLowerCase()}`;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derived, expectedBuf);
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

export interface JwtPayload {
  sub: string;
  email: string;
  fullName: string;
  role: UserRole;
  did: string;
  walletAddress: string;
  iat: number;
  exp: number;
}

export function signJwt(payload: Omit<JwtPayload, 'iat' | 'exp'>, expiresInSeconds = 60 * 60 * 12): string {
  const now = Math.floor(Date.now() / 1000);
  const fullPayload: JwtPayload = {
    ...payload,
    iat: now,
    exp: now + expiresInSeconds,
  };
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify(fullPayload));
  const signature = crypto
    .createHmac('sha256', RUNTIME_JWT_SECRET)
    .update(`${header}.${body}`)
    .digest();
  return `${header}.${body}.${base64UrlEncode(signature)}`;
}

export function verifyJwt(token: string): JwtPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const expectedSig = base64UrlEncode(
      crypto.createHmac('sha256', RUNTIME_JWT_SECRET).update(`${header}.${body}`).digest()
    );
    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }
    const decoded = JSON.parse(base64UrlDecode(body)) as JwtPayload;
    if (!decoded.exp || decoded.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export async function createDemoIdentity(params: {
  fullName: string;
  email: string;
  role: UserRole;
}): Promise<{
  did: string;
  walletAddress: string;
  credential: VerifiableCredential;
}> {
  const wallet = Wallet.createRandom();
  const walletAddress = wallet.address;
  const did = `did:fintrust:${walletAddress.toLowerCase()}`;
  const issuedAt = new Date().toISOString();

  const subject = {
    id: did,
    fullName: params.fullName,
    email: params.email,
    role: params.role,
    walletAddress,
    kycTier: 'Demo-Verified-Identity-Level-1',
  };

  const canonicalMessage = JSON.stringify({
    issuer: AUTHORITY_DID,
    issuanceDate: issuedAt,
    credentialSubject: subject,
  });

  const signature = await authorityWallet.signMessage(canonicalMessage);

  const credential: VerifiableCredential = {
    '@context': ['https://www.w3.org/2018/credentials/v1'],
    type: ['VerifiableCredential', 'FinTrustIdentityCredential'],
    id: `urn:uuid:${crypto.randomUUID()}`,
    issuer: AUTHORITY_DID,
    issuanceDate: issuedAt,
    credentialSubject: subject,
    proof: {
      type: 'EcdsaSecp256k1Signature2019',
      created: issuedAt,
      verificationMethod: `${AUTHORITY_DID}#key-1`,
      proofPurpose: 'assertionMethod',
      signature,
    },
  };

  return { did, walletAddress, credential };
}

export function verifyIdentityCredential(credential: VerifiableCredential): {
  valid: boolean;
  recoveredSigner: string | null;
  expectedIssuerAddress: string;
} {
  try {
    const canonicalMessage = JSON.stringify({
      issuer: credential.issuer,
      issuanceDate: credential.issuanceDate,
      credentialSubject: credential.credentialSubject,
    });
    const recoveredSigner = verifyMessage(canonicalMessage, credential.proof.signature);
    return {
      valid: recoveredSigner.toLowerCase() === authorityWallet.address.toLowerCase(),
      recoveredSigner,
      expectedIssuerAddress: authorityWallet.address,
    };
  } catch {
    return {
      valid: false,
      recoveredSigner: null,
      expectedIssuerAddress: authorityWallet.address,
    };
  }
}
