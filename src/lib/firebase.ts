import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, type Auth } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore, type Firestore } from 'firebase/firestore';

declare const __LOCAL_FIREBASE_CONFIG__: Record<string, string | undefined> | null | undefined;

const localConfig =
  typeof __LOCAL_FIREBASE_CONFIG__ !== 'undefined' && __LOCAL_FIREBASE_CONFIG__
    ? __LOCAL_FIREBASE_CONFIG__
    : {};

function pickConfigValue(localVal?: string, envVal?: string): string {
  const localTrimmed = typeof localVal === 'string' ? localVal.trim() : '';
  if (localTrimmed) return localTrimmed;

  const envTrimmed = typeof envVal === 'string' ? envVal.trim() : '';
  if (
    envTrimmed &&
    envTrimmed.length > 3 &&
    !['t', 'true', 'false', 'null', 'undefined'].includes(envTrimmed.toLowerCase())
  ) {
    return envTrimmed;
  }
  return '';
}

const firebaseConfig = {
  apiKey: pickConfigValue(localConfig.apiKey, import.meta.env.VITE_FIREBASE_API_KEY),
  authDomain: pickConfigValue(localConfig.authDomain, import.meta.env.VITE_FIREBASE_AUTH_DOMAIN),
  projectId: pickConfigValue(localConfig.projectId, import.meta.env.VITE_FIREBASE_PROJECT_ID),
  storageBucket: pickConfigValue(localConfig.storageBucket, import.meta.env.VITE_FIREBASE_STORAGE_BUCKET),
  messagingSenderId: pickConfigValue(localConfig.messagingSenderId, import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID),
  appId: pickConfigValue(localConfig.appId, import.meta.env.VITE_FIREBASE_APP_ID),
  measurementId: pickConfigValue(localConfig.measurementId, import.meta.env.VITE_FIREBASE_MEASUREMENT_ID),
};

const firestoreDatabaseId =
  pickConfigValue(localConfig.firestoreDatabaseId, import.meta.env.VITE_FIREBASE_DATABASE_ID) ||
  '(default)';

export const isFirebaseConfigured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);

let app: FirebaseApp | null = null;
let firestoreInstance: Firestore | null = null;
let authInstance: Auth | null = null;
let providerInstance: GoogleAuthProvider | null = null;

if (isFirebaseConfigured) {
  app = initializeApp(firebaseConfig);
  firestoreInstance = getFirestore(app, firestoreDatabaseId);
  authInstance = getAuth(app);
  providerInstance = new GoogleAuthProvider();
  providerInstance.setCustomParameters({ prompt: 'select_account' });
}

export const db = firestoreInstance as Firestore;
export const auth = authInstance as Auth;
export const googleProvider = (providerInstance || new GoogleAuthProvider()) as GoogleAuthProvider;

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
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: authInstance?.currentUser?.uid,
      email: authInstance?.currentUser?.email,
      emailVerified: authInstance?.currentUser?.emailVerified,
      isAnonymous: authInstance?.currentUser?.isAnonymous,
      tenantId: authInstance?.currentUser?.tenantId,
      providerInfo:
        authInstance?.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<boolean> {
  if (!isFirebaseConfigured || !firestoreInstance) return false;
  try {
    await getDocFromServer(doc(firestoreInstance, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes('the client is offline')) {
      console.error('Firebase client appears offline. Verify firebase-applet-config.json.');
      return false;
    }
    return true;
  }
}
