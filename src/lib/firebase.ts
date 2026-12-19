import { initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  updateProfile,
  User as FirebaseUser,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  setDoc,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

export const firestoreDb = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const firebaseAuth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: firebaseAuth.currentUser?.uid,
      email: firebaseAuth.currentUser?.email,
      emailVerified: firebaseAuth.currentUser?.emailVerified,
      isAnonymous: firebaseAuth.currentUser?.isAnonymous,
      tenantId: firebaseAuth.currentUser?.tenantId,
      providerInfo:
        firebaseAuth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  return errInfo;
}

export async function testFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(firestoreDb, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration. Firestore client is offline.');
    }
    return false;
  }
}

// Run startup connectivity probe
void testFirestoreConnection();

export {
  createUserWithEmailAndPassword,
  firebaseSignOut,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
};
export type { FirebaseUser };

function sanitizeFirestoreAvatarUrl(avatarUrl: string): string {
  if (!avatarUrl || avatarUrl.startsWith('data:') || avatarUrl.length > 2048) {
    return '';
  }
  return avatarUrl;
}

function getActiveFirebaseUid(): string | null {
  return firebaseAuth.currentUser?.uid ?? null;
}

export async function syncUserAccountToFirestore(params: {
  uid: string;
  fullName: string;
  email: string;
  role: 'borrower' | 'lender' | 'admin' | 'auditor';
  did: string;
  walletAddress: string;
  profileStatus: 'INCOMPLETE' | 'COMPLETED';
  identityStatus: 'Not Started' | 'Pending' | 'Verified' | 'Rejected';
  documentStatus: 'Documents Pending' | 'Under Review' | 'All Required Documents Submitted';
  biometricStatus: 'Not Enabled' | 'Device Supported' | 'Enabled';
  signatureStatus?: 'Not Uploaded' | 'Uploaded' | 'Verified';
  avatarUrl?: string;
  createdAt?: string;
  updatedAt?: string;
}): Promise<void> {
  const activeUid = getActiveFirebaseUid();
  if (!activeUid || activeUid !== params.uid) return;

  const docPath = `users/${params.uid}`;
  try {
    await setDoc(
      doc(firestoreDb, 'users', params.uid),
      {
        uid: params.uid,
        fullName: params.fullName,
        email: params.email,
        role: params.role === 'admin' || params.role === 'auditor' ? 'borrower' : params.role,
        did: params.did,
        walletAddress: params.walletAddress,
        profileStatus: params.profileStatus,
        identityStatus: params.identityStatus,
        documentStatus: params.documentStatus,
        biometricStatus: params.biometricStatus,
        signatureStatus: params.signatureStatus || 'Not Uploaded',
        avatarUrl: sanitizeFirestoreAvatarUrl(params.avatarUrl || ''),
        createdAt: params.createdAt || new Date().toISOString(),
        updatedAt: params.updatedAt || new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, docPath);
  }
}

export async function syncUserProfileToFirestore(params: {
  uid: string;
  fullName: string;
  dateOfBirth: string;
  gender?: string;
  email: string;
  mobileNumber: string;
  nationality: string;
  address: string;
  city: string;
  state: string;
  postalCode: string;
  occupation: string;
  employmentStatus: string;
  companyName: string;
  incomeSource: string;
  workExperienceYears: number;
  educationQualification: string;
  employmentType: string;
  monthlyIncome: number;
  monthlyExpenses: number;
  existingLoansCount: number;
  existingMonthlyEmi: number;
  repaymentHistoryScore: number;
  preferredLoanAmount: number;
  loanPurpose: string;
  completionPercent: number;
  confirmed: boolean;
  updatedAt?: string;
}): Promise<void> {
  const activeUid = getActiveFirebaseUid();
  if (!activeUid || activeUid !== params.uid) return;

  const docPath = `userProfiles/${params.uid}`;
  try {
    await setDoc(
      doc(firestoreDb, 'userProfiles', params.uid),
      {
        ...params,
        updatedAt: params.updatedAt || new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, docPath);
  }
}

export async function syncIdentityToFirestore(params: {
  uid: string;
  demoAadhaarRef?: string;
  demoPanRef?: string;
  dateOfBirth?: string;
  nameMatchStatus?: 'Matched' | 'Mismatch' | 'Pending';
  identityStatus: 'Not Started' | 'Pending' | 'Verified' | 'Rejected';
  digitalSignatureVerified: boolean;
  credentialTimestamp?: string;
  biometricEnabled: boolean;
  biometricCredentialId?: string;
  biometricDeviceStatus?: string;
  updatedAt?: string;
}): Promise<void> {
  const activeUid = getActiveFirebaseUid();
  if (!activeUid || activeUid !== params.uid) return;

  const docPath = `identityVerifications/${params.uid}`;
  try {
    await setDoc(
      doc(firestoreDb, 'identityVerifications', params.uid),
      {
        uid: params.uid,
        demoAadhaarRef: params.demoAadhaarRef || '',
        demoPanRef: params.demoPanRef || '',
        dateOfBirth: params.dateOfBirth || '',
        nameMatchStatus: params.nameMatchStatus || 'Pending',
        identityStatus: params.identityStatus,
        digitalSignatureVerified: params.digitalSignatureVerified,
        credentialTimestamp: params.credentialTimestamp || '',
        biometricEnabled: params.biometricEnabled,
        biometricCredentialId: params.biometricCredentialId || '',
        biometricDeviceStatus: params.biometricDeviceStatus || 'Not Checked',
        updatedAt: params.updatedAt || new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, docPath);
  }
}

export async function syncUserSignatureToFirestore(params: {
  id: string;
  uid: string;
  fileName: string;
  mimeType: string;
  sha256Hex: string;
  status: 'Not Uploaded' | 'Uploaded' | 'Verified';
  consentConfirmed: boolean;
  signatureDigestHex?: string;
  uploadedAt: string;
  verifiedAt?: string;
}): Promise<void> {
  const activeUid = getActiveFirebaseUid();
  if (!activeUid || activeUid !== params.uid) return;

  const docPath = `userSignatures/${params.uid}`;
  try {
    await setDoc(
      doc(firestoreDb, 'userSignatures', params.uid),
      {
        id: params.id,
        uid: params.uid,
        fileName: params.fileName,
        mimeType: params.mimeType,
        sha256Hex: params.sha256Hex,
        status: params.status,
        consentConfirmed: params.consentConfirmed,
        signatureDigestHex: params.signatureDigestHex || '',
        uploadedAt: params.uploadedAt,
        verifiedAt: params.verifiedAt || '',
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, docPath);
  }
}

export async function syncLoanDocumentToFirestore(params: {
  id: string;
  uid: string;
  loanId?: string | null;
  docKey: string;
  docType: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  status: 'Not Uploaded' | 'Uploaded' | 'Under Review' | 'Verified' | 'Rejected';
  requiredCategory?: string;
  detectedCategory?: string;
  ocrStatus?: string;
  aiConfidence?: number;
  classificationResult?: string;
  rejectionReason?: string;
  sha256Hex: string;
  ipfsCid?: string | null;
  uploadedAt: string;
}): Promise<void> {
  const activeUid = getActiveFirebaseUid();
  if (!activeUid || activeUid !== params.uid) return;

  const docPath = `loanDocuments/${params.id}`;
  try {
    await setDoc(doc(firestoreDb, 'loanDocuments', params.id), {
      id: params.id,
      uid: params.uid,
      ...(params.loanId ? { loanId: params.loanId } : {}),
      docKey: params.docKey,
      docType: params.docType,
      fileName: params.fileName,
      mimeType: params.mimeType,
      sizeBytes: params.sizeBytes,
      status: params.status,
      ...(params.requiredCategory ? { requiredCategory: params.requiredCategory } : {}),
      ...(params.detectedCategory ? { detectedCategory: params.detectedCategory } : {}),
      ...(params.ocrStatus ? { ocrStatus: params.ocrStatus } : {}),
      ...(typeof params.aiConfidence === 'number' ? { aiConfidence: params.aiConfidence } : {}),
      ...(params.classificationResult ? { classificationResult: params.classificationResult } : {}),
      ...(params.rejectionReason ? { rejectionReason: params.rejectionReason } : {}),
      sha256Hex: params.sha256Hex,
      ...(params.ipfsCid ? { ipfsCid: params.ipfsCid } : {}),
      uploadedAt: params.uploadedAt,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, docPath);
  }
}

export async function syncLoanApplicationToFirestore(params: {
  id: string;
  borrowerId: string;
  borrowerName: string;
  purpose: string;
  requestedAmount: number;
  outstandingBalance: number;
  status: string;
  riskCategory: string;
  decisionReason?: string;
  lenderId?: string | null;
  ipfsCid?: string | null;
  createdAt: string;
  updatedAt: string;
}): Promise<void> {
  const activeUid = getActiveFirebaseUid();
  if (!activeUid) return;

  const docPath = `loanApplications/${params.id}`;
  try {
    await setDoc(
      doc(firestoreDb, 'loanApplications', params.id),
      {
        id: params.id,
        borrowerId: params.borrowerId,
        borrowerName: params.borrowerName,
        purpose: params.purpose,
        requestedAmount: params.requestedAmount,
        outstandingBalance: params.outstandingBalance,
        status: params.status,
        riskCategory: params.riskCategory,
        ...(params.decisionReason ? { decisionReason: params.decisionReason } : {}),
        ...(params.lenderId ? { lenderId: params.lenderId } : {}),
        ...(params.ipfsCid ? { ipfsCid: params.ipfsCid } : {}),
        createdAt: params.createdAt,
        updatedAt: params.updatedAt,
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, docPath);
  }
}

export async function syncRepaymentToFirestore(params: {
  id: string;
  loanId: string;
  borrowerId: string;
  amount: number;
  remainingBalance: number;
  contractTxHash: string;
  createdAt: string;
}): Promise<void> {
  const activeUid = getActiveFirebaseUid();
  if (!activeUid || activeUid !== params.borrowerId) return;

  const docPath = `repayments/${params.id}`;
  try {
    await setDoc(doc(firestoreDb, 'repayments', params.id), params);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, docPath);
  }
}
