import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileCheck2,
  Fingerprint,
  KeyRound,
  ScanSearch,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { SignatureSection } from '../components/SignatureSection';
import { syncIdentityToFirestore, syncLoanDocumentToFirestore } from '../lib/firebase';
import {
  checkWebAuthnSupport,
  mapWebAuthnError,
  prepareAuthenticationRequestOptions,
  prepareRegistrationCreationOptions,
  serializeAuthenticationCredential,
  serializeRegistrationCredential,
} from '../lib/webauthn';
import {
  BiometricAuditEvent,
  DetailedUserProfile,
  IdentityVerificationRecord,
  StoredDocumentRecord,
  UserProfile,
  WebAuthnCredentialRecord,
} from '../types';

export function IdentityVerificationPage() {
  const { user, token, apiFetch, refreshUser, notify, navigate } = useAuth();
  const [profile, setProfile] = useState<DetailedUserProfile | null>(null);
  const [identity, setIdentity] = useState<IdentityVerificationRecord | null>(null);
  const [kycDocs, setKycDocs] = useState<StoredDocumentRecord[]>([]);
  const [passkeys, setPasskeys] = useState<WebAuthnCredentialRecord[]>([]);
  const [biometricAuditEvents, setBiometricAuditEvents] = useState<BiometricAuditEvent[]>([]);
  const [loading, setLoading] = useState(true);

  // Demo KYC fields
  const [demoAadhaarRef, setDemoAadhaarRef] = useState('');
  const [demoPanRef, setDemoPanRef] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [enteredName, setEnteredName] = useState('');
  const [savingDetails, setSavingDetails] = useState(false);

  // Document upload & AI result
  const [docType, setDocType] = useState('Simulated Demo Aadhaar Card');
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [verifyingDocSigId, setVerifyingDocSigId] = useState<string | null>(null);
  const [docUploadFeedback, setDocUploadFeedback] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  // Digital Signature Challenge
  const [challenge, setChallenge] = useState<string | null>(null);
  const [signingChallenge, setSigningChallenge] = useState(false);

  // Real WebAuthn / Biometric & Backup Passcode MFA
  const [webAuthnSupported, setWebAuthnSupported] = useState<boolean | null>(null);
  const [platformCapable, setPlatformCapable] = useState<boolean | null>(null);
  const [capabilityHint, setCapabilityHint] = useState<string>('Checking device authenticator support...');
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [biometricConsent, setBiometricConsent] = useState(false);
  const [deviceLabel, setDeviceLabel] = useState('');
  const [biometricNotice, setBiometricNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showBackupPinForm, setShowBackupPinForm] = useState(false);
  const [backupPin, setBackupPin] = useState('');
  const [verifyPinInput, setVerifyPinInput] = useState('');

  async function loadKyc() {
    const res = await apiFetch<{
      user: UserProfile;
      profile: DetailedUserProfile | null;
      identity: IdentityVerificationRecord | null;
      kycDocuments: StoredDocumentRecord[];
      passkeys: WebAuthnCredentialRecord[];
      biometricAuditEvents: BiometricAuditEvent[];
    }>('/api/kyc');
    setProfile(res.profile);
    setIdentity(res.identity);
    setKycDocs(res.kycDocuments || []);
    setPasskeys(res.passkeys || []);
    setBiometricAuditEvents(res.biometricAuditEvents || []);
    setDemoAadhaarRef(res.identity?.demoAadhaarRef || '');
    setDemoPanRef(res.identity?.demoPanRef || '');
    setDateOfBirth(res.identity?.dateOfBirth || res.profile?.dateOfBirth || '');
    setEnteredName(res.profile?.fullName || res.user?.fullName || '');

    if (res.identity) {
      void syncIdentityToFirestore({
        uid: res.user.id,
        demoAadhaarRef: res.identity.demoAadhaarRef,
        demoPanRef: res.identity.demoPanRef,
        dateOfBirth: res.identity.dateOfBirth,
        nameMatchStatus: res.identity.nameMatchStatus,
        identityStatus: res.identity.identityStatus,
        digitalSignatureVerified: res.identity.digitalSignatureVerified,
        credentialTimestamp: res.identity.credentialTimestamp,
        biometricEnabled: res.identity.biometricEnabled,
        biometricCredentialId: res.identity.biometricCredentialId,
        biometricDeviceStatus: res.identity.biometricDeviceStatus,
        updatedAt: res.identity.updatedAt,
      });
    }
  }

  useEffect(() => {
    loadKyc()
      .catch((err: any) => notify('error', err.message || 'Failed to load KYC status.'))
      .finally(() => setLoading(false));

    async function probeWebAuthn() {
      const support = await checkWebAuthnSupport();
      setWebAuthnSupported(support.supported);
      setPlatformCapable(support.platformAvailable);
      setCapabilityHint(support.reason);
    }
    void probeWebAuthn();
  }, []);

  function generateMockDemoRefs() {
    const rand4 = Math.floor(1000 + Math.random() * 9000);
    const rand4b = Math.floor(1000 + Math.random() * 9000);
    setDemoAadhaarRef(`DEMO-AAD-${rand4}-${rand4b}`);
    setDemoPanRef(`DEMOP${rand4}F`);
  }

  async function handleSaveDemoDetails(e: React.FormEvent) {
    e.preventDefault();
    setSavingDetails(true);
    try {
      const res = await apiFetch<{
        identity: IdentityVerificationRecord;
        nameMatchStatus: string;
        dobMatched: boolean;
      }>('/api/kyc/details', {
        method: 'POST',
        body: JSON.stringify({
          demoAadhaarRef,
          demoPanRef,
          dateOfBirth,
          enteredName,
        }),
      });
      setIdentity(res.identity);
      await refreshUser();
      await loadKyc();
      if (res.nameMatchStatus === 'Matched') {
        notify('success', 'Demo KYC references verified & name matched against profile.');
      } else {
        notify('error', 'Name or Date of Birth does not match your saved profile.');
      }
    } catch (err: any) {
      notify('error', err.message || 'Failed to save demo KYC details.');
    } finally {
      setSavingDetails(false);
    }
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'].includes(file.type.toLowerCase())) {
      notify('error', 'Only PDF, JPG, JPEG, or PNG sample identity files are supported.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      notify('error', 'File size must be 5 MB or less.');
      return;
    }
    setUploadingDoc(true);
    setDocUploadFeedback(null);

    const requiredCategory =
      docType === 'Simulated Demo Aadhaar Card'
        ? 'Aadhaar Demo Document'
        : docType === 'Simulated Demo PAN Card'
          ? 'PAN Demo Document'
          : 'Address Proof';

    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read file.'));
        reader.readAsDataURL(file);
      });

      const response = await fetch('/api/documents/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          category: 'kyc',
          docKey: 'kyc_identity_sample',
          docType,
          requiredCategory,
          fileName: file.name,
          mimeType: file.type.toLowerCase(),
          base64Data,
        }),
      });
      const res = await response.json().catch(() => ({}));

      if (res.document) {
        void syncLoanDocumentToFirestore({
          id: res.document.id,
          uid: res.document.user_id,
          docKey: res.document.doc_key,
          docType: res.document.doc_type,
          fileName: res.document.file_name,
          mimeType: res.document.mime_type,
          sizeBytes: res.document.size_bytes,
          status: res.document.status,
          requiredCategory: res.document.required_category,
          detectedCategory: res.document.detected_category,
          ocrStatus: res.document.ocr_status,
          aiConfidence: res.document.ai_confidence,
          classificationResult: res.document.classification_result,
          rejectionReason: res.document.rejection_reason,
          sha256Hex: res.document.sha256_hex,
          ipfsCid: res.document.ipfs_cid,
          uploadedAt: res.document.uploaded_at,
        });
      }

      await refreshUser();
      await loadKyc();

      const sigNote = res.signatureVerification?.message ? ` | Signature: ${res.signatureVerification.message}` : '';

      if (response.status === 422 || res.accepted === false) {
        const msg = `${res.document?.classification_result || res.classification?.classificationResult || 'REJECTED'}: ${
          res.error || res.document?.rejection_reason || 'Document rejected by local OCR verification.'
        }${sigNote}`;
        setDocUploadFeedback({ type: 'error', text: msg });
        notify('error', msg);
      } else if (!response.ok) {
        throw new Error(res.error || `Upload failed (${response.status}).`);
      } else if (res.document?.status === 'Under Review') {
        const msg = `${res.document.classification_result || 'MANUAL REVIEW REQUIRED'}: ${
          res.document.rejection_reason || `Uploaded "${res.document.file_name}". Sent for lender manual review.`
        }${sigNote}`;
        setDocUploadFeedback({ type: 'info', text: msg });
        notify('info', msg);
      } else {
        const msg = `${res.document.classification_result || 'VERIFIED'}: "${res.document.file_name}" identified as ${
          res.document.detected_category
        } (${Math.round((res.document.ai_confidence || 0) * 100)}% confidence). ${
          res.document.analysis_summary || ''
        }${sigNote}`.trim();
        setDocUploadFeedback({ type: 'success', text: msg });
        notify('success', msg);
      }
    } catch (err: any) {
      setDocUploadFeedback({ type: 'error', text: err.message || 'Upload failed.' });
      notify('error', err.message || 'Upload failed.');
    } finally {
      setUploadingDoc(false);
      e.target.value = '';
    }
  }

  async function handleVerifyDocSignature(docId: string) {
    setVerifyingDocSigId(docId);
    try {
      const res = await apiFetch<{
        document: StoredDocumentRecord;
        signatureVerification: { status: string; message: string };
      }>(`/api/documents/${encodeURIComponent(docId)}/verify-signature`, { method: 'POST' });
      const sv = res.signatureVerification;
      setDocUploadFeedback({
        type: sv.status === 'Verified' ? 'success' : sv.status === 'Not Verified' ? 'error' : 'info',
        text: sv.message,
      });
      notify(sv.status === 'Verified' ? 'success' : sv.status === 'Not Verified' ? 'error' : 'info', sv.message);
      await loadKyc();
    } catch (err: any) {
      notify('error', err.message || 'Signature verification failed.');
    } finally {
      setVerifyingDocSigId(null);
    }
  }

  async function downloadSampleKycPdf() {
    try {
      const sampleKey = docType === 'Simulated Demo PAN Card' ? 'pan_proof' : docType === 'Sample Address Certificate' ? 'address_proof' : 'kyc_identity_sample';
      const res = await fetch(`/api/documents/sample-pdf/${sampleKey}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Unable to generate sample PDF.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `synthetic-${sampleKey}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      notify('error', err.message);
    }
  }

  async function previewDocument(docId: string) {
    try {
      const res = await fetch(`/api/documents/file/${docId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Unable to load preview.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const win = window.open(url, '_blank', 'noopener,noreferrer');
      if (!win) {
        const a = document.createElement('a');
        a.href = url;
        a.download = `${docId}`;
        a.click();
      }
    } catch (err: any) {
      notify('error', err.message);
    }
  }

  async function handleRequestAndSignChallenge() {
    setSigningChallenge(true);
    try {
      const ch = await apiFetch<{ challenge: string }>('/api/kyc/challenge', { method: 'POST' });
      setChallenge(ch.challenge);
      const confirmed = await apiFetch<{ identity: IdentityVerificationRecord; identityStatus: string }>(
        '/api/kyc/sign-confirm',
        {
          method: 'POST',
          body: JSON.stringify({ consentAccepted: true }),
        }
      );
      setIdentity(confirmed.identity);
      await refreshUser();
      await loadKyc();
      notify(
        'success',
        confirmed.identityStatus === 'Verified'
          ? 'DID challenge confirmed and attestation recorded — Demo KYC status is now Verified!'
          : 'DID challenge confirmed. Complete demo references and verified document upload to finalize KYC.'
      );
    } catch (err: any) {
      notify('error', err.message || 'DID challenge confirmation failed.');
    } finally {
      setSigningChallenge(false);
    }
  }

  async function handleWebAuthnEnroll() {
    if (!user) return;
    if (!biometricConsent) {
      notify('error', 'Please confirm explicit biometric passkey consent before registering.');
      return;
    }
    const support = await checkWebAuthnSupport();
    if (!support.supported) {
      setBiometricNotice({ type: 'error', text: support.reason });
      notify('error', support.reason);
      return;
    }

    setBiometricBusy(true);
    setBiometricNotice(null);
    try {
      const optRes = await apiFetch<{ options: any; challengeId: string }>('/api/webauthn/register/options', {
        method: 'POST',
      });
      const creationOptions = prepareRegistrationCreationOptions(optRes.options);
      const credential = (await navigator.credentials.create({
        publicKey: creationOptions,
      })) as PublicKeyCredential | null;

      if (!credential) {
        throw new Error('Passkey enrollment was cancelled by the user.');
      }

      const serialized = serializeRegistrationCredential(credential);
      const regRes = await apiFetch<{
        verified: boolean;
        credentialId: string;
        userVerified?: boolean;
        verificationMode?: string;
        deviceType?: string;
      }>('/api/webauthn/register/verify', {
        method: 'POST',
        body: JSON.stringify({
          challengeId: optRes.challengeId,
          consentAccepted: true,
          deviceLabel: deviceLabel.trim() || undefined,
          response: serialized,
        }),
      });

      if (!regRes?.verified) {
        throw new Error('Backend cryptographic registration verification failed.');
      }

      setDeviceLabel('');
      await refreshUser();
      await loadKyc();
      const modeLabel = regRes.verificationMode || (regRes.userVerified ? 'Biometric / Device PIN (UV)' : 'Device Presence');
      const successMsg = `FIDO2 / WebAuthn passkey cryptographically verified on backend (${modeLabel}; only public key stored).`;
      setBiometricNotice({ type: 'success', text: successMsg });
      notify('success', successMsg);
    } catch (err: any) {
      const mapped = mapWebAuthnError(err);
      void apiFetch('/api/webauthn/audit-client-event', {
        method: 'POST',
        body: JSON.stringify({
          eventType: mapped.code,
          details: mapped.message,
        }),
      }).catch(() => undefined);
      setBiometricNotice({ type: 'error', text: mapped.message });
      notify('error', mapped.message);
    } finally {
      setBiometricBusy(false);
    }
  }

  async function handleWebAuthnVerifyTest() {
    const support = await checkWebAuthnSupport();
    if (!support.supported) {
      setBiometricNotice({ type: 'error', text: support.reason });
      notify('error', support.reason);
      return;
    }
    setBiometricBusy(true);
    setBiometricNotice(null);
    try {
      const optRes = await apiFetch<{ options: any; challengeId: string }>('/api/webauthn/auth/options', {
        method: 'POST',
      });
      const requestOptions = prepareAuthenticationRequestOptions(optRes.options);
      const assertion = (await navigator.credentials.get({
        publicKey: requestOptions,
      })) as PublicKeyCredential | null;
      if (!assertion) {
        throw new Error('Biometric verification prompt was cancelled.');
      }

      const verifyRes = await apiFetch<{
        verified: boolean;
        verifiedAt: string;
        userVerified?: boolean;
        verificationMode?: string;
      }>('/api/webauthn/auth/verify', {
        method: 'POST',
        body: JSON.stringify({
          challengeId: optRes.challengeId,
          response: serializeAuthenticationCredential(assertion),
        }),
      });

      if (!verifyRes?.verified) {
        throw new Error('Backend passkey challenge signature verification failed.');
      }

      await loadKyc();
      const modeLabel =
        verifyRes.verificationMode || (verifyRes.userVerified ? 'Biometric / Device PIN (UV)' : 'Device Presence');
      const msg = `Backend verified passkey signature via ${modeLabel} at ${new Date(verifyRes.verifiedAt).toLocaleTimeString()}!`;
      setBiometricNotice({ type: 'success', text: msg });
      notify('success', msg);
    } catch (err: any) {
      const mapped = mapWebAuthnError(err);
      void apiFetch('/api/webauthn/audit-client-event', {
        method: 'POST',
        body: JSON.stringify({
          eventType: `VERIFY_${mapped.code}`,
          details: mapped.message,
        }),
      }).catch(() => undefined);
      setBiometricNotice({ type: 'error', text: mapped.message });
      notify('error', mapped.message);
    } finally {
      setBiometricBusy(false);
    }
  }

  async function handleRevokePasskey(credentialId: string) {
    setBiometricBusy(true);
    try {
      await apiFetch(`/api/webauthn/credentials/${encodeURIComponent(credentialId)}`, {
        method: 'DELETE',
      });
      await refreshUser();
      await loadKyc();
      notify('info', 'Biometric passkey revoked.');
    } catch (err: any) {
      notify('error', err.message || 'Failed to revoke passkey.');
    } finally {
      setBiometricBusy(false);
    }
  }

  async function handleAlternativeAuthEnroll(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(backupPin.trim())) {
      notify('error', 'Enter a 6-digit numeric backup MFA passcode.');
      return;
    }
    setBiometricBusy(true);
    try {
      await apiFetch('/api/kyc/biometric', {
        method: 'POST',
        body: JSON.stringify({
          method: 'alternative-pin',
          passcode: backupPin.trim(),
        }),
      });
      setBackupPin('');
      setShowBackupPinForm(false);
      await refreshUser();
      await loadKyc();
      notify('success', 'Salted 6-digit backup MFA passcode configured.');
    } catch (err: any) {
      notify('error', err.message);
    } finally {
      setBiometricBusy(false);
    }
  }

  async function handleVerifyBackupPin(e: React.FormEvent) {
    e.preventDefault();
    setBiometricBusy(true);
    try {
      await apiFetch('/api/kyc/biometric/verify-pin', {
        method: 'POST',
        body: JSON.stringify({ passcode: verifyPinInput.trim() }),
      });
      setVerifyPinInput('');
      await loadKyc();
      notify('success', 'Backup 6-digit MFA passcode verified.');
    } catch (err: any) {
      notify('error', err.message || 'Invalid backup passcode.');
    } finally {
      setBiometricBusy(false);
    }
  }

  if (loading) {
    return <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  const activePasskeys = passkeys.filter((p) => !p.revoked);

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Header & Simulation Notice */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-bold text-slate-900">
              Digital Identity, Signature &amp; Demo KYC Verification
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Demo KYC matching, AI-validated document upload, uploaded signature + cryptographic e-sign, and real FIDO2
              WebAuthn passkeys.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                user?.identityStatus === 'Verified' ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {user?.identityStatus === 'Verified' ? (
                <CheckCircle2 className="w-4 h-4" />
              ) : (
                <ShieldAlert className="w-4 h-4" />
              )}
              <span>KYC Status: {user?.identityStatus}</span>
            </span>
          </div>
        </div>

        <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-xs text-amber-900">
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>
            <strong>Hackathon Simulation Notice:</strong> Use ONLY fictional mock identifiers starting with{' '}
            <code className="font-mono font-semibold">DEMO</code> (e.g., <code className="font-mono">DEMO-AAD-4821-9012</code>{' '}
            and <code className="font-mono">DEMOP1234F</code>). Never enter real Aadhaar/PAN numbers or upload raw
            biometric images.
          </span>
        </div>

        {!profile && (
          <div className="p-3.5 rounded-lg bg-blue-50 border border-blue-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-blue-900">
            <span>Complete your 4-step profile first so name &amp; date-of-birth matching can validate accurately.</span>
            <button
              type="button"
              onClick={() => navigate('profile-wizard')}
              className="px-3 py-1.5 rounded-md bg-blue-600 text-white font-semibold whitespace-nowrap self-start sm:self-auto"
            >
              Complete Profile
            </button>
          </div>
        )}
      </div>

      {/* Section A & Section C Grid */}
      <div className="grid lg:grid-cols-12 gap-6">
        <form onSubmit={handleSaveDemoDetails} className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h3 className="font-display text-base font-bold text-slate-900">
              A. Simulated Demo Identity Details
            </h3>
            <button
              type="button"
              onClick={generateMockDemoRefs}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-800 whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5 text-blue-600" />
              <span>Generate Mock Refs</span>
            </button>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Demo Aadhaar Reference *</label>
              <input
                type="text"
                required
                value={demoAadhaarRef}
                onChange={(e) => setDemoAadhaarRef(e.target.value)}
                placeholder="DEMO-AAD-4821-9012"
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Demo PAN Reference *</label>
              <input
                type="text"
                required
                value={demoPanRef}
                onChange={(e) => setDemoPanRef(e.target.value)}
                placeholder="DEMOP1234F"
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Name on Demo Document *</label>
              <input
                type="text"
                required
                value={enteredName}
                onChange={(e) => setEnteredName(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Date of Birth *</label>
              <input
                type="date"
                required
                value={dateOfBirth}
                onChange={(e) => setDateOfBirth(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-3 pt-1">
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs">
              <span className="text-slate-500">Name Matching Status</span>
              <p
                className={`font-semibold mt-0.5 ${
                  identity?.nameMatchStatus === 'Matched'
                    ? 'text-emerald-700'
                    : identity?.nameMatchStatus === 'Mismatch'
                      ? 'text-red-700'
                      : 'text-slate-700'
                }`}
              >
                {identity?.nameMatchStatus || 'Pending'}
              </p>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs">
              <span className="text-slate-500">Identity Verification Status</span>
              <p className="font-semibold text-slate-900 mt-0.5">
                {identity?.identityStatus || user?.identityStatus || 'Not Started'}
              </p>
            </div>
          </div>

          <button
            type="submit"
            disabled={savingDetails}
            className="px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold"
          >
            {savingDetails ? 'Verifying Demo Refs...' : 'Verify Demo Identity Details'}
          </button>
        </form>

        {/* C. DID Challenge Confirmation */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between space-y-4">
          <div className="space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">C. DID Challenge Confirmation</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Confirm a fresh server-issued nonce challenge to bind your FinTrust DID and KYC attestation digest to this
              Demo KYC session. (Note: Use your uploaded handwritten signature below for loan PDFs.)
            </p>

            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2 text-xs">
              <div>
                <span className="text-slate-500">Identity ID (DID):</span>
                <p className="font-mono text-slate-900 break-all mt-0.5">{user?.did}</p>
              </div>
              <div className="flex justify-between pt-1">
                <span className="text-slate-500">Credential Status:</span>
                <span className="font-semibold text-slate-900">Active (ECDSA)</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Challenge Status:</span>
                <span
                  className={`font-semibold ${
                    identity?.digitalSignatureVerified ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {identity?.digitalSignatureVerified ? 'Challenge Confirmed' : 'Awaiting Confirmation'}
                </span>
              </div>
              {identity?.credentialTimestamp && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Timestamp:</span>
                  <span className="font-mono text-slate-700">
                    {new Date(identity.credentialTimestamp).toLocaleString()}
                  </span>
                </div>
              )}
              {(challenge || identity?.signatureHex) && (
                <div className="pt-1 border-t border-slate-200">
                  <span className="text-slate-500">Challenge Attestation Digest:</span>
                  <p className="font-mono text-[11px] text-blue-700 break-all mt-0.5">
                    {identity?.signatureHex || challenge}
                  </p>
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            disabled={signingChallenge}
            onClick={handleRequestAndSignChallenge}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#0A1628] hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold"
          >
            <KeyRound className="w-4 h-4" />
            <span>
              {signingChallenge
                ? 'Confirming Challenge...'
                : identity?.digitalSignatureVerified
                  ? 'Refresh Challenge Confirmation'
                  : 'Confirm Verification Challenge'}
            </span>
          </button>
        </div>
      </div>

      {/* Borrower Uploaded Signature & Cryptographic E-Sign */}
      <SignatureSection onStatusChanged={() => void refreshUser()} />

      {/* Section B: Sample Identity Document Upload with AI Verification */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="font-display text-base font-bold text-slate-900">
              B. AI-Validated Identity Document Upload (PDF, JPG, JPEG, PNG)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Every uploaded file undergoes multimodal OCR and content classification—mismatched documents and
              unrelated screenshots are automatically rejected.
            </p>
          </div>
          <button
            type="button"
            onClick={downloadSampleKycPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap self-start sm:self-auto"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download Synthetic Sample PDF</span>
          </button>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <select
            value={docType}
            onChange={(e) => setDocType(e.target.value)}
            className="px-3.5 py-2.5 rounded-lg border border-slate-300 text-xs bg-white sm:w-64"
          >
            <option value="Simulated Demo Aadhaar Card">Simulated Demo Aadhaar Card</option>
            <option value="Simulated Demo PAN Card">Simulated Demo PAN Card</option>
            <option value="Sample Address Certificate">Sample Address Certificate</option>
          </select>

          <label className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap">
            <Upload className="w-4 h-4" />
            <span>{uploadingDoc ? 'Analyzing with AI OCR...' : 'Upload Sample Document'}</span>
            <input
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
              onChange={handleFileUpload}
              disabled={uploadingDoc}
              className="hidden"
            />
          </label>
        </div>

        {docUploadFeedback && (
          <div
            className={`p-3.5 rounded-lg border text-xs ${
              docUploadFeedback.type === 'error'
                ? 'bg-red-50 border-red-200 text-red-800'
                : docUploadFeedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-blue-50 border-blue-200 text-blue-900'
            }`}
          >
            {docUploadFeedback.text}
          </div>
        )}

        {kycDocs.length === 0 ? (
          <p className="text-xs text-slate-500 py-2">No sample identity document uploaded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="pb-2.5 font-medium">Required / Selected</th>
                  <th className="pb-2.5 font-medium">Uploaded File</th>
                  <th className="pb-2.5 font-medium">AI Detected Type</th>
                  <th className="pb-2.5 font-medium">AI Confidence</th>
                  <th className="pb-2.5 font-medium">OCR</th>
                  <th className="pb-2.5 font-medium">Verification Status</th>
                  <th className="pb-2.5 font-medium">Signature Match</th>
                  <th className="pb-2.5 font-medium">Explanation / Reason</th>
                  <th className="pb-2.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {kycDocs.map((d) => (
                  <tr key={d.id}>
                    <td className="py-3 font-medium text-slate-900">{d.required_category || d.doc_type}</td>
                    <td className="py-3 font-mono text-slate-700">{d.file_name}</td>
                    <td className="py-3 text-slate-800">{d.detected_category || '—'}</td>
                    <td className="py-3 font-mono text-slate-700">
                      {typeof d.ai_confidence === 'number' ? `${Math.round(d.ai_confidence * 100)}%` : '—'}
                    </td>
                    <td className="py-3 font-mono text-slate-600">{d.ocr_status || '—'}</td>
                    <td
                      className={`py-3 font-semibold ${
                        d.status === 'Verified'
                          ? 'text-emerald-700'
                          : d.status === 'Rejected'
                            ? 'text-red-700'
                            : 'text-amber-700'
                      }`}
                    >
                      <div>{d.classification_result || d.status}</div>
                      <div className="text-[10px] font-normal text-slate-500">{d.status}</div>
                    </td>
                    <td className="py-3">
                      {d.signature_verification_status ? (
                        <div className="space-y-0.5">
                          <span
                            className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold ${
                              d.signature_verification_status === 'Verified'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : d.signature_verification_status === 'Not Verified'
                                  ? 'bg-red-50 text-red-700 border-red-200'
                                  : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            {d.signature_verification_status}
                          </span>
                          {typeof d.signature_match_score === 'number' && (
                            <div className="font-mono text-[10px] text-slate-500">
                              {Math.round(d.signature_match_score)}% match
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">Not checked</span>
                      )}
                    </td>
                    <td className="py-3 text-slate-700 max-w-[240px]">
                      {d.rejection_reason ? (
                        <span className="text-red-700">{d.rejection_reason}</span>
                      ) : (
                        d.analysis_summary || '—'
                      )}
                      {d.signature_verification_message && (
                        <div className="text-[10px] text-slate-500 mt-1">{d.signature_verification_message}</div>
                      )}
                    </td>
                    <td className="py-3 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        disabled={verifyingDocSigId === d.id}
                        onClick={() => void handleVerifyDocSignature(d.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 text-slate-700 font-semibold"
                      >
                        <ScanSearch className="w-3 h-3" />
                        <span>{verifyingDocSigId === d.id ? 'Checking...' : 'Verify Sig'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => previewDocument(d.id)}
                        className="inline-flex items-center gap-1 text-blue-600 font-semibold hover:underline"
                      >
                        <span>View</span>
                        <ExternalLink className="w-3 h-3" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Section D: Real WebAuthn Biometric Authentication */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Fingerprint className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="font-display text-base font-bold text-slate-900">
                D. Biometric Authentication (FIDO2 / WebAuthn Passkeys)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Server-verified challenge &amp; public-key signature checks via your device authenticator. FinTrust stores
                ONLY your cryptographic public key—never raw fingerprint images or biometric templates.
              </p>
            </div>
          </div>

          <span className="text-xs font-mono font-semibold text-slate-700 whitespace-nowrap">
            Status: {user?.biometricStatus}
          </span>
        </div>

        <div className="grid sm:grid-cols-2 gap-4 text-xs">
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
            <span className="text-slate-500">Device Capability</span>
            <p className={`font-semibold mt-1 ${platformCapable ? 'text-emerald-800' : 'text-slate-900'}`}>
              {webAuthnSupported === null ? 'Checking device WebAuthn support...' : capabilityHint}
            </p>
          </div>
          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
            <span className="text-slate-500">Enrolled Passkeys / MFA</span>
            <p className="font-mono text-slate-900 mt-1">
              {activePasskeys.length > 0
                ? `${activePasskeys.length} active FIDO2 passkey(s)`
                : identity?.biometricDeviceStatus || 'Not enrolled yet'}
            </p>
          </div>
        </div>

        <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-3">
          <div className="grid sm:grid-cols-2 gap-3 items-center">
            <input
              type="text"
              value={deviceLabel}
              onChange={(e) => setDeviceLabel(e.target.value)}
              placeholder="Device Label (optional, e.g., Touch ID Laptop)"
              className="px-3.5 py-2 rounded-lg border border-slate-300 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={biometricConsent}
                onChange={(e) => setBiometricConsent(e.target.checked)}
                className="mt-0.5 w-4 h-4 text-blue-600 rounded border-slate-300"
              />
              <span>I consent to register a FIDO2 public-key passkey for biometric login &amp; KYC verification.</span>
            </label>
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={biometricBusy}
              onClick={handleWebAuthnEnroll}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold"
            >
              <Fingerprint className="w-4 h-4" />
              <span>{biometricBusy ? 'Awaiting Authenticator...' : 'Register Device Passkey (WebAuthn)'}</span>
            </button>

            {activePasskeys.length > 0 && (
              <button
                type="button"
                disabled={biometricBusy}
                onClick={handleWebAuthnVerifyTest}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#0A1628] hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>Verify Identity with Biometric Passkey</span>
              </button>
            )}

            <button
              type="button"
              disabled={biometricBusy}
              onClick={() => setShowBackupPinForm((s) => !s)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold"
            >
              <KeyRound className="w-4 h-4 text-slate-600" />
              <span>Configure 6-Digit Backup MFA Passcode</span>
            </button>
          </div>
        </div>

        {biometricNotice && (
          <div
            className={`p-3.5 rounded-lg border text-xs ${
              biometricNotice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            {biometricNotice.text}
          </div>
        )}

        {showBackupPinForm && (
          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
            <p className="text-xs text-slate-600">
              Fallback when hardware WebAuthn is blocked/unsupported: configure a salted 6-digit MFA passcode.
            </p>
            <div className="flex flex-wrap gap-3 items-center">
              <form onSubmit={handleAlternativeAuthEnroll} className="flex items-center gap-2">
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={backupPin}
                  onChange={(e) => setBackupPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="New 6-digit PIN"
                  className="px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono bg-white w-36"
                />
                <button
                  type="submit"
                  disabled={biometricBusy}
                  className="px-3.5 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold"
                >
                  Save Backup PIN
                </button>
              </form>

              {identity?.alternativePinVerified && (
                <form onSubmit={handleVerifyBackupPin} className="flex items-center gap-2">
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={verifyPinInput}
                    onChange={(e) => setVerifyPinInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="Test PIN"
                    className="px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono bg-white w-28"
                  />
                  <button
                    type="submit"
                    disabled={biometricBusy}
                    className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold"
                  >
                    Verify PIN
                  </button>
                </form>
              )}
            </div>
          </div>
        )}

        {/* Active / Revoked Passkeys Table */}
        {passkeys.length > 0 && (
          <div className="overflow-x-auto pt-2">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="pb-2 font-medium">Device Passkey</th>
                  <th className="pb-2 font-medium">RP ID</th>
                  <th className="pb-2 font-medium">Verification Mode</th>
                  <th className="pb-2 font-medium">Sign Counter</th>
                  <th className="pb-2 font-medium">Last Verified</th>
                  <th className="pb-2 font-medium">State</th>
                  <th className="pb-2 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {passkeys.map((pk) => (
                  <tr key={pk.id}>
                    <td className="py-2.5 font-semibold text-slate-900">
                      <div>{pk.deviceLabel}</div>
                      {pk.deviceType && (
                        <div className="text-[10px] font-mono text-slate-400">{pk.deviceType}</div>
                      )}
                    </td>
                    <td className="py-2.5 font-mono text-slate-600">{pk.rpId}</td>
                    <td className="py-2.5 font-mono text-slate-700">
                      {pk.userVerified ? 'Biometric / PIN (UV)' : 'Presence Verified'}
                    </td>
                    <td className="py-2.5 font-mono text-slate-700">{pk.counter}</td>
                    <td className="py-2.5 font-mono text-slate-500">
                      {pk.lastUsedAt ? new Date(pk.lastUsedAt).toLocaleString() : 'Never'}
                    </td>
                    <td className={`py-2.5 font-semibold ${pk.revoked ? 'text-red-600' : 'text-emerald-700'}`}>
                      {pk.revoked ? 'Revoked' : 'Active'}
                    </td>
                    <td className="py-2.5 text-right">
                      {!pk.revoked && (
                        <button
                          type="button"
                          onClick={() => handleRevokePasskey(pk.id)}
                          className="inline-flex items-center gap-1 text-red-600 hover:underline font-semibold"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Revoke</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Biometric Audit Log */}
        {biometricAuditEvents.length > 0 && (
          <div className="pt-3 border-t border-slate-200 space-y-1.5">
            <h4 className="text-xs font-bold text-slate-800">Biometric &amp; Passkey Audit Trail</h4>
            <div className="space-y-1 max-h-36 overflow-y-auto">
              {biometricAuditEvents.map((ev) => (
                <div key={ev.id} className="text-[11px] flex justify-between gap-3 py-1 border-b border-slate-100 last:border-b-0">
                  <div>
                    <span className="font-mono font-semibold text-blue-700">{ev.event_type}</span>{' '}
                    <span className="text-slate-600">{ev.details}</span>
                  </div>
                  <span className="font-mono text-slate-400 whitespace-nowrap shrink-0">
                    {new Date(ev.timestamp).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {user?.profileStatus === 'COMPLETED' && user?.identityStatus === 'Verified' && (
        <div className="bg-[#0A1628] text-white rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <FileCheck2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <h4 className="font-display text-base font-bold">Profile &amp; Demo KYC Verified</h4>
              <p className="text-xs text-slate-300 mt-0.5">
                Proceed to Loan Application to upload your employment-specific documents and run AI credit risk scoring.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('loan-apply')}
            className="px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold whitespace-nowrap shrink-0"
          >
            Go to Loan Application →
          </button>
        </div>
      )}
    </div>
  );
}
