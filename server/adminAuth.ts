import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Request } from 'express';
import { cleanEnvValue, loadServerEnvFiles } from './env.ts';

const DEFAULT_ADMIN_USERNAMES = ['admin', 'lkg'];

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface FirebaseAppletConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId: string;
}

let cachedConfig: FirebaseAppletConfig | null = null;

function resolveFirebaseConfigFile(): string | null {
  const candidates = [
    path.join(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(__dirname, '..', 'firebase-applet-config.json'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

export function getFirebaseServerConfig(): FirebaseAppletConfig {
  if (cachedConfig) return cachedConfig;
  loadServerEnvFiles();

  const envProjectId =
    cleanEnvValue(process.env.FIREBASE_PROJECT_ID) ||
    cleanEnvValue(process.env.VITE_FIREBASE_PROJECT_ID);
  const envApiKey =
    cleanEnvValue(process.env.FIREBASE_API_KEY) ||
    cleanEnvValue(process.env.VITE_FIREBASE_API_KEY);
  const envDatabaseId =
    cleanEnvValue(process.env.FIREBASE_DATABASE_ID) ||
    cleanEnvValue(process.env.VITE_FIREBASE_DATABASE_ID) ||
    cleanEnvValue(process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID);

  let fileCfg: Partial<FirebaseAppletConfig> = {};
  try {
    const filePath = resolveFirebaseConfigFile();
    if (filePath) {
      fileCfg = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<FirebaseAppletConfig>;
    }
  } catch {
    // Ignore malformed or unreadable config file
  }

  // Only fall back to '(default)' AFTER checking both explicit env vars and firebase-applet-config.json
  cachedConfig = {
    projectId: envProjectId || cleanEnvValue(fileCfg.projectId) || '',
    apiKey: envApiKey || cleanEnvValue(fileCfg.apiKey) || '',
    firestoreDatabaseId:
      envDatabaseId || cleanEnvValue(fileCfg.firestoreDatabaseId) || '(default)',
  };
  return cachedConfig;
}

export function resetAdminAuthConfigCacheForTests(): void {
  cachedConfig = null;
}

function getAllowedAdminUsernames(): Set<string> {
  loadServerEnvFiles();
  const raw = cleanEnvValue(process.env.ADMIN_USERNAMES);
  const list = raw
    ? raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    : DEFAULT_ADMIN_USERNAMES;
  return new Set(list);
}

function getAllowedAdminEmails(): Set<string> {
  loadServerEnvFiles();
  const raw = cleanEnvValue(process.env.ADMIN_EMAILS);
  if (!raw) return new Set();
  return new Set(raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
}

export interface VerifiedAdminActor {
  ok: true;
  uid: string;
  username: string;
  email: string | null;
}

export interface RejectedAdminActor {
  ok: false;
  status: 401 | 403 | 500;
  error: string;
}

/**
 * Verifies a Firebase ID token via Identity Toolkit accounts:lookup (using only the
 * public web apiKey) and confirms the authenticated user's Firestore profile username
 * or configured ADMIN_EMAILS matches an authorized analytics admin.
 */
export async function verifyAdminRequest(
  req: Request,
): Promise<VerifiedAdminActor | RejectedAdminActor> {
  const authHeader = String(req.headers.authorization || '').trim();
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match || !match[1]) {
    return { ok: false, status: 401, error: 'Missing Authorization Bearer token.' };
  }
  const idToken = match[1].trim();
  const cfg = getFirebaseServerConfig();
  if (!cfg.apiKey || !cfg.projectId) {
    return {
      ok: false,
      status: 500,
      error: 'Firebase config is unavailable on server to verify admin token.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(cfg.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: controller.signal,
      },
    );
    if (!lookupRes.ok) {
      return { ok: false, status: 401, error: 'Invalid or expired sign-in token.' };
    }
    const lookupData = (await lookupRes.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        emailVerified?: boolean;
        displayName?: string;
      }>;
    };
    const user = lookupData.users?.[0];
    if (!user?.localId) {
      return { ok: false, status: 401, error: 'Unable to resolve authenticated user.' };
    }

    const email = (user.email || '').trim().toLowerCase() || null;
    const allowedEmails = getAllowedAdminEmails();
    if (email && allowedEmails.has(email)) {
      return {
        ok: true,
        uid: user.localId,
        username: email.split('@')[0],
        email,
      };
    }

    const databaseId = cfg.firestoreDatabaseId || '(default)';
    const dbId = encodeURIComponent(databaseId);
    const projectId = encodeURIComponent(cfg.projectId);
    const uid = encodeURIComponent(user.localId);
    const docRes = await fetch(
      `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${dbId}/documents/users/${uid}`,
      {
        headers: { Authorization: `Bearer ${idToken}` },
        signal: controller.signal,
      },
    );

    if (docRes.ok) {
      const docData = (await docRes.json()) as {
        fields?: {
          username?: { stringValue?: string };
          usernameLower?: { stringValue?: string };
        };
      };
      const username = (
        docData.fields?.usernameLower?.stringValue ||
        docData.fields?.username?.stringValue ||
        ''
      )
        .trim()
        .toLowerCase();

      if (username && getAllowedAdminUsernames().has(username)) {
        return {
          ok: true,
          uid: user.localId,
          username,
          email,
        };
      }
      return {
        ok: false,
        status: 403,
        error: `Account @${username || 'user'} is not authorized for admin controls.`,
      };
    }

    if (docRes.status === 404) {
      return {
        ok: false,
        status: 403,
        error: `User profile not found in Firestore database "${databaseId}". Open Profile once to finish setup, then refresh Analytics.`,
      };
    }
    if (docRes.status === 403) {
      return {
        ok: false,
        status: 403,
        error:
          user.emailVerified === false
            ? 'Please verify your email address before accessing Admin Analytics.'
            : `Firestore denied access to your profile in database "${databaseId}" (HTTP 403).`,
      };
    }

    return {
      ok: false,
      status: 403,
      error: `Unable to confirm admin role from user profile (Firestore HTTP ${docRes.status} on database "${databaseId}").`,
    };
  } catch {
    return {
      ok: false,
      status: 401,
      error: 'Admin token verification timed out. Please try again.',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Optionally resolves the authenticated Firebase user's UID from a Bearer ID token.
 * Returns null if no token is provided or if verification fails.
 */
export async function verifyOptionalFirebaseUser(
  req: Request,
): Promise<{ uid: string; email: string | null } | null> {
  const authHeader = String(req.headers.authorization || '').trim();
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match || !match[1]) return null;
  const idToken = match[1].trim();
  const cfg = getFirebaseServerConfig();
  if (!cfg.apiKey || !cfg.projectId) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(cfg.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: controller.signal,
      },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      users?: Array<{ localId?: string; email?: string }>;
    };
    const user = data.users?.[0];
    if (!user?.localId) return null;
    return {
      uid: user.localId,
      email: (user.email || '').trim().toLowerCase() || null,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

