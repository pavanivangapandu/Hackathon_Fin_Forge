import { useEffect, useState } from 'react';

export function base64UrlToUint8Array(base64url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64url.length % 4)) % 4);
  const base64 = (base64url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function arrayBufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function prepareRegistrationCreationOptions(serverOptions: any): PublicKeyCredentialCreationOptions {
  return {
    ...serverOptions,
    challenge: base64UrlToUint8Array(serverOptions.challenge),
    user: {
      ...serverOptions.user,
      id: base64UrlToUint8Array(serverOptions.user.id),
    },
    excludeCredentials: Array.isArray(serverOptions.excludeCredentials)
      ? serverOptions.excludeCredentials.map((cred: any) => ({
          ...cred,
          id: base64UrlToUint8Array(cred.id),
        }))
      : [],
  };
}

export function prepareAuthenticationRequestOptions(serverOptions: any): PublicKeyCredentialRequestOptions {
  return {
    ...serverOptions,
    challenge: base64UrlToUint8Array(serverOptions.challenge),
    allowCredentials: Array.isArray(serverOptions.allowCredentials)
      ? serverOptions.allowCredentials.map((cred: any) => ({
          ...cred,
          id: base64UrlToUint8Array(cred.id),
        }))
      : undefined,
  };
}

export function serializeRegistrationCredential(cred: PublicKeyCredential) {
  const response = cred.response as AuthenticatorAttestationResponse & {
    getTransports?: () => string[];
    getPublicKeyAlgorithm?: () => number;
    getPublicKey?: () => ArrayBuffer | null;
    getAuthenticatorData?: () => ArrayBuffer;
  };
  return {
    id: cred.id,
    rawId: arrayBufferToBase64Url(cred.rawId),
    type: cred.type,
    authenticatorAttachment: (cred as any).authenticatorAttachment,
    clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
    response: {
      clientDataJSON: arrayBufferToBase64Url(response.clientDataJSON),
      attestationObject: arrayBufferToBase64Url(response.attestationObject),
      transports: typeof response.getTransports === 'function' ? response.getTransports() : undefined,
      publicKeyAlgorithm:
        typeof response.getPublicKeyAlgorithm === 'function' ? response.getPublicKeyAlgorithm() : undefined,
      publicKey:
        typeof response.getPublicKey === 'function' && response.getPublicKey()
          ? arrayBufferToBase64Url(response.getPublicKey()!)
          : undefined,
      authenticatorData:
        typeof response.getAuthenticatorData === 'function'
          ? arrayBufferToBase64Url(response.getAuthenticatorData())
          : undefined,
    },
  };
}

export function serializeAuthenticationCredential(cred: PublicKeyCredential) {
  const response = cred.response as AuthenticatorAssertionResponse;
  return {
    id: cred.id,
    rawId: arrayBufferToBase64Url(cred.rawId),
    type: cred.type,
    authenticatorAttachment: (cred as any).authenticatorAttachment,
    clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
    response: {
      clientDataJSON: arrayBufferToBase64Url(response.clientDataJSON),
      authenticatorData: arrayBufferToBase64Url(response.authenticatorData),
      signature: arrayBufferToBase64Url(response.signature),
      userHandle: response.userHandle ? arrayBufferToBase64Url(response.userHandle) : undefined,
    },
  };
}

export interface WebAuthnSupportStatus {
  supported: boolean;
  secureContext: boolean;
  platformAvailable: boolean;
  reason: string;
}

export async function checkWebAuthnSupport(): Promise<WebAuthnSupportStatus> {
  if (typeof window === 'undefined') {
    return { supported: false, secureContext: false, platformAvailable: false, reason: 'Browser context unavailable.' };
  }
  const secureContext = Boolean(window.isSecureContext);
  if (!secureContext) {
    return {
      supported: false,
      secureContext: false,
      platformAvailable: false,
      reason: 'Biometric passkeys require HTTPS (or localhost). Open this app over HTTPS or use the Backup 6-Digit MFA Passcode.',
    };
  }
  if (!('PublicKeyCredential' in window) || !navigator.credentials) {
    return {
      supported: false,
      secureContext: true,
      platformAvailable: false,
      reason: 'This browser does not support WebAuthn biometric passkeys. Use a modern browser or the Backup 6-Digit MFA Passcode.',
    };
  }
  try {
    const platformAvailable = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    return {
      supported: true,
      secureContext: true,
      platformAvailable,
      reason: platformAvailable
        ? 'Device biometric authenticator (Fingerprint / Face ID / Windows Hello) is supported.'
        : 'Built-in platform biometric authenticator is unavailable or restricted in this frame; roaming FIDO2 keys or the Backup 6-Digit MFA Passcode can still be used.',
    };
  } catch {
    return {
      supported: true,
      secureContext: true,
      platformAvailable: false,
      reason: 'Could not detect built-in biometric sensor (possibly restricted by browser or iframe policy). You can still try a security key or use the Backup 6-Digit MFA Passcode.',
    };
  }
}

export function mapWebAuthnError(err: unknown): { code: string; message: string } {
  const name = (err as any)?.name || '';
  const msg = err instanceof Error ? err.message : String(err || 'Unknown WebAuthn error');

  if (name === 'AbortError') {
    return {
      code: 'USER_ABORTED',
      message: 'Biometric verification was interrupted or cancelled before completing. Please try again.',
    };
  }
  if (name === 'NotAllowedError') {
    return {
      code: 'USER_CANCELLED_OR_BLOCKED',
      message:
        'Biometric prompt was cancelled, timed out, or blocked by an embedded iframe policy. Retry directly in a top-level tab or use the Backup 6-Digit MFA Passcode.',
    };
  }
  if (name === 'NotReadableError' || name === 'ConstraintError') {
    return {
      code: 'AUTHENTICATOR_UNAVAILABLE',
      message:
        'Your device biometric authenticator is unavailable or has no biometric/PIN configured. Enable device biometrics or use the Backup 6-Digit MFA Passcode.',
    };
  }
  if (name === 'SecurityError' || name === 'NotSupportedError') {
    return {
      code: 'DEVICE_UNSUPPORTED',
      message:
        'Hardware WebAuthn biometric passkeys are not supported on this device or browser origin. Use the Backup 6-Digit MFA Passcode.',
    };
  }
  if (name === 'InvalidStateError') {
    return {
      code: 'CREDENTIAL_EXISTS',
      message: 'This device passkey is already registered for your FinTrust account.',
    };
  }
  return { code: 'WEBAUTHN_FAILED', message: msg };
}

/**
 * Fetches an authenticated image endpoint (such as /api/signatures/file/:userId)
 * with Authorization: Bearer <token> and returns a revocable Object URL.
 */
export function useAuthImageUrl(previewUrl: string | null | undefined, token: string | null): string | null {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!previewUrl || !token) {
      setObjectUrl(null);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;

    fetch(previewUrl, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return res.blob();
      })
      .then((blob) => {
        if (!blob || cancelled) return;
        createdUrl = URL.createObjectURL(blob);
        setObjectUrl(createdUrl);
      })
      .catch(() => {
        if (!cancelled) setObjectUrl(null);
      });

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [previewUrl, token]);

  return objectUrl;
}
