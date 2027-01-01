import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';

const DEFAULT_ADMIN_USERNAMES = ['admin', 'lkg'];

interface FirebaseAppletConfig {
  projectId?: string;
  apiKey?: string;
  firestoreDatabaseId?: string;
}

let cachedConfig: FirebaseAppletConfig | null = null;

function getFirebaseConfig(): FirebaseAppletConfig {
  if (cachedConfig) return cachedConfig;
  const fromEnv: FirebaseAppletConfig = {
    projectId: (process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || '').trim(),
    apiKey: (process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY || '').trim(),
    firestoreDatabaseId: (
      process.env.FIREBASE_DATABASE_ID ||
      process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID ||
      '(default)'
    ).trim(),
  };

  try {
    const filePath = path.join(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as FirebaseAppletConfig;
      cachedConfig = {
        projectId: fromEnv.projectId || parsed.projectId || '',
        apiKey: fromEnv.apiKey || parsed.apiKey || '',
        firestoreDatabaseId: fromEnv.firestoreDatabaseId || parsed.firestoreDatabaseId || '(default)',
      };
      return cachedConfig;
    }
  } catch {
    // Ignore file read errors
  }
  cachedConfig = fromEnv;
  return cachedConfig;
}

function getAllowedAdminUsernames(): Set<string> {
  const raw = (process.env.ADMIN_USERNAMES || '').trim();
  const list = raw
    ? raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    : DEFAULT_ADMIN_USERNAMES;
  return new Set(list);
}

function getAllowedAdminEmails(): Set<string> {
  const raw = (process.env.ADMIN_EMAILS || '').trim();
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
  const cfg = getFirebaseConfig();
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
      users?: Array<{ localId?: string; email?: string; displayName?: string }>;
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

    const dbId = encodeURIComponent(cfg.firestoreDatabaseId || '(default)');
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

    return {
      ok: false,
      status: 403,
      error: 'Unable to confirm admin role from user profile.',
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
