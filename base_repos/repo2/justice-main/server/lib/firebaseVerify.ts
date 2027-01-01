/**
 * Shared Firebase ID Token & Admin/LKG Profile Verification (Server-Side)
 *
 * Fixes "Account profile check failed" on Render / production environments where
 * `firebase-applet-config.json` is gitignored:
 * - Verifies RS256 ID token signatures directly against Google's official x509 certs
 *   (no Firebase API key env var required on the server!).
 * - Falls back through `firebase-applet-config.json`, `FIREBASE_*` / `VITE_FIREBASE_*`
 *   env vars, and the project's public identifiers so Firestore REST always queries
 *   the exact configured database (`ai-studio-sona-2c696363-c5d5-4480-8f69-93d49f86455e`).
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const SECURE_TOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const DEFAULT_PROJECT_ID = 'fine-sublime-5tpdm';
const DEFAULT_DATABASE_ID = 'ai-studio-sona-2c696363-c5d5-4480-8f69-93d49f86455e';
const ALLOWED_ADMIN_USERNAMES = new Set(['admin', 'lkg']);

interface FirebaseAppletConfig {
  projectId?: string;
  apiKey?: string;
  firestoreDatabaseId?: string;
}

interface CertCache {
  certs: Record<string, string>;
  expiresAtMs: number;
}

let certCache: CertCache = { certs: {}, expiresAtMs: 0 };

export function loadFirebaseServerConfig(): {
  projectId: string;
  firestoreDatabaseId: string;
  apiKey?: string;
} {
  let fileCfg: FirebaseAppletConfig = {};
  try {
    const p = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(p)) {
      fileCfg = JSON.parse(fs.readFileSync(p, 'utf8')) as FirebaseAppletConfig;
    }
  } catch {
    // Ignore unreadable file and use env / public defaults
  }

  const cleanEnv = (v?: string): string => {
    const trimmed = (v || '').trim();
    if (
      !trimmed ||
      trimmed.length <= 3 ||
      ['t', 'true', 'false', 'null', 'undefined'].includes(trimmed.toLowerCase())
    ) {
      return '';
    }
    return trimmed;
  };

  const projectId = (
    fileCfg.projectId?.trim() ||
    cleanEnv(process.env.FIREBASE_PROJECT_ID) ||
    cleanEnv(process.env.VITE_FIREBASE_PROJECT_ID) ||
    DEFAULT_PROJECT_ID
  ).trim();

  const firestoreDatabaseId = (
    fileCfg.firestoreDatabaseId?.trim() ||
    cleanEnv(process.env.FIREBASE_DATABASE_ID) ||
    cleanEnv(process.env.VITE_FIREBASE_DATABASE_ID) ||
    DEFAULT_DATABASE_ID
  ).trim();

  const apiKey =
    (
      fileCfg.apiKey?.trim() ||
      cleanEnv(process.env.FIREBASE_API_KEY) ||
      cleanEnv(process.env.VITE_FIREBASE_API_KEY) ||
      ''
    ).trim() || undefined;

  return { projectId, firestoreDatabaseId, apiKey };
}

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    return JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as T;
  } catch {
    return null;
  }
}

async function getGoogleSecureTokenCerts(forceRefresh = false): Promise<Record<string, string>> {
  if (!forceRefresh && certCache.expiresAtMs > Date.now() && Object.keys(certCache.certs).length > 0) {
    return certCache.certs;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(SECURE_TOKEN_CERTS_URL, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Could not fetch Firebase signing certificates (${res.status}).`);
    }
    const certs = (await res.json()) as Record<string, string>;
    const cc = res.headers.get('cache-control') ?? '';
    const maxAgeMatch = cc.match(/max-age=(\d+)/i);
    const maxAgeSec = maxAgeMatch ? Math.min(21600, Math.max(300, Number(maxAgeMatch[1]))) : 3600;
    certCache = {
      certs,
      expiresAtMs: Date.now() + maxAgeSec * 1000,
    };
    return certs;
  } finally {
    clearTimeout(timer);
  }
}

export interface VerifiedFirebaseToken {
  ok: true;
  uid: string;
  email?: string;
  emailVerified: boolean;
  projectId: string;
  firestoreDatabaseId: string;
}

export interface FailedFirebaseToken {
  ok: false;
  statusCode: number;
  reason: string;
}

/**
 * Verifies a Firebase Auth ID token using Google's official RS256 x509 certs.
 */
export async function verifyFirebaseIdToken(
  idToken: string
): Promise<VerifiedFirebaseToken | FailedFirebaseToken> {
  const cleanToken = idToken.trim();
  const parts = cleanToken.split('.');
  if (parts.length !== 3) {
    return { ok: false, statusCode: 401, reason: 'Malformed authentication token.' };
  }

  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(parts[0]);
  const payload = decodeBase64UrlJson<{
    aud?: string;
    iss?: string;
    sub?: string;
    user_id?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
  }>(parts[1]);

  if (!header || !payload || header.alg !== 'RS256' || !header.kid) {
    return { ok: false, statusCode: 401, reason: 'Invalid session token header.' };
  }

  const { projectId, firestoreDatabaseId } = loadFirebaseServerConfig();
  const nowSec = Math.floor(Date.now() / 1000);

  if (payload.aud !== projectId) {
    return { ok: false, statusCode: 401, reason: 'Session token project mismatch.' };
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    return { ok: false, statusCode: 401, reason: 'Session token issuer mismatch.' };
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    return { ok: false, statusCode: 401, reason: 'Session token expired. Please refresh and sign in again.' };
  }
  if (typeof payload.iat === 'number' && payload.iat > nowSec + 300) {
    return { ok: false, statusCode: 401, reason: 'Session token timestamp is invalid.' };
  }

  const uid = (payload.sub || payload.user_id || '').trim();
  if (!uid) {
    return { ok: false, statusCode: 401, reason: 'Session token is missing user ID.' };
  }

  try {
    let certs = await getGoogleSecureTokenCerts(false);
    let certPem = certs[header.kid];
    if (!certPem) {
      certs = await getGoogleSecureTokenCerts(true);
      certPem = certs[header.kid];
    }
    if (!certPem) {
      return { ok: false, statusCode: 401, reason: 'Signing key not recognized. Please sign in again.' };
    }

    const signedData = `${parts[0]}.${parts[1]}`;
    const sigNorm = parts[2].replace(/-/g, '+').replace(/_/g, '/');
    const sigBuf = Buffer.from(sigNorm + '='.repeat((4 - (sigNorm.length % 4)) % 4), 'base64');

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(signedData);
    verifier.end();
    if (!verifier.verify(certPem, sigBuf)) {
      return { ok: false, statusCode: 401, reason: 'Invalid session token signature.' };
    }
  } catch (err) {
    return {
      ok: false,
      statusCode: 502,
      reason: err instanceof Error ? err.message : 'Unable to verify authentication token right now.',
    };
  }

  return {
    ok: true,
    uid,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    emailVerified: payload.email_verified === true,
    projectId,
    firestoreDatabaseId,
  };
}

/**
 * Verifies a Firebase ID token AND checks Firestore `/users/{uid}` for `admin` or `lkg`.
 */
export async function verifyAnalyticsAdminToken(
  idToken: string
): Promise<
  | { ok: true; uid: string; username: string }
  | { ok: false; statusCode: number; reason: string }
> {
  const verified = await verifyFirebaseIdToken(idToken);
  if (!verified.ok) return verified;

  if (!verified.emailVerified) {
    return { ok: false, statusCode: 403, reason: 'A verified email account is required to access Admin Analytics.' };
  }

  const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    verified.projectId
  )}/databases/${encodeURIComponent(verified.firestoreDatabaseId)}/documents/users/${encodeURIComponent(
    verified.uid
  )}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const docRes = await fetch(docUrl, {
      headers: { Authorization: `Bearer ${idToken.trim()}` },
      signal: controller.signal,
    });

    if (docRes.status === 404) {
      return {
        ok: false,
        statusCode: 403,
        reason: `Account profile not found in database "${verified.firestoreDatabaseId}". Open Profile once to finish setup.`,
      };
    }
    if (docRes.status === 401 || docRes.status === 403) {
      return {
        ok: false,
        statusCode: 403,
        reason: `Unable to read your account profile from Firestore (HTTP ${docRes.status}). Please sign out and sign back in.`,
      };
    }
    if (!docRes.ok) {
      return {
        ok: false,
        statusCode: 502,
        reason: `Firestore profile lookup failed (HTTP ${docRes.status}).`,
      };
    }

    const docData = (await docRes.json()) as {
      fields?: {
        usernameLower?: { stringValue?: string };
        username?: { stringValue?: string };
      };
    };

    const usernameRaw = (
      docData.fields?.usernameLower?.stringValue ||
      docData.fields?.username?.stringValue ||
      ''
    ).trim();
    const lower = usernameRaw.toLowerCase();

    if (!ALLOWED_ADMIN_USERNAMES.has(lower)) {
      return {
        ok: false,
        statusCode: 403,
        reason: `Restricted to admin and lkg accounts (signed in as @${usernameRaw || 'unknown'}).`,
      };
    }

    return { ok: true, uid: verified.uid, username: lower };
  } catch (err) {
    return {
      ok: false,
      statusCode: 502,
      reason: err instanceof Error ? `Profile check error: ${err.message}` : 'Profile check timed out.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export function extractBearerToken(authHeader?: string): string {
  if (!authHeader || typeof authHeader !== 'string') return '';
  return authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
}
