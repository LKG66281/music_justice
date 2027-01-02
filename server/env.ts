import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';

export const YOUTUBE_API_KEY_CANDIDATES = [
  'YOUTUBE_API_KEY',
  'YOUTUBE_DATA_API_KEY',
  'YT_API_KEY',
  'GOOGLE_YOUTUBE_API_KEY',
  'VITE_YOUTUBE_API_KEY',
] as const;

export const SUPABASE_URL_CANDIDATES = [
  'SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_URL',
  'VITE_SUPABASE_URL',
] as const;

export const SUPABASE_SECRET_KEY_CANDIDATES = [
  'SUPABASE_SECRET_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_SERVICE_KEY',
] as const;

export const GEMINI_API_KEY_CANDIDATES = [
  'GEMINI_API_KEY',
  'MUSIC_API_KEY',
] as const;

export const JAMENDO_CLIENT_ID_CANDIDATES = ['JAMENDO_CLIENT_ID'] as const;

let envFilesLoaded = false;
let envFilesSnapshot = {
  dotEnvExists: false,
  dotEnvLocalExists: false,
  loadedPaths: [] as string[],
};

/**
 * Loads `.env` and `.env.local` (if present) without overriding environment variables
 * already provided by the hosting runtime (AI Studio Secrets, Render, Docker, or tests).
 */
export function loadServerEnvFiles(options: { force?: boolean; cwd?: string } = {}) {
  if (envFilesLoaded && !options.force && !options.cwd) {
    return envFilesSnapshot;
  }

  const baseDir = options.cwd || process.cwd();
  const candidates = [
    path.join(baseDir, '.env.local'),
    path.join(baseDir, '.env'),
  ];
  const loadedPaths: string[] = [];

  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      dotenv.config({ path: filePath, override: false, quiet: true });
      loadedPaths.push(path.basename(filePath));
    }
  }

  const snapshot = {
    dotEnvExists: fs.existsSync(path.join(baseDir, '.env')),
    dotEnvLocalExists: fs.existsSync(path.join(baseDir, '.env.local')),
    loadedPaths,
  };

  if (!options.cwd) {
    envFilesLoaded = true;
    envFilesSnapshot = snapshot;
  }

  return snapshot;
}

/**
 * Normalizes raw env values by trimming whitespace, stripping matching wrapping quotes,
 * and discarding common placeholder values.
 */
export function cleanEnvValue(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  let val = raw.trim();
  while (
    val.length >= 2 &&
    ((val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'")))
  ) {
    val = val.slice(1, -1).trim();
  }
  if (!val) return '';

  const upper = val.toUpperCase();
  if (
    upper === 'UNDEFINED' ||
    upper === 'NULL' ||
    upper === 'TRUE' ||
    upper === 'FALSE' ||
    upper === 'REPLACE_ME' ||
    upper === 'CHANGEME' ||
    upper === 'NONE' ||
    upper.startsWith('MY_') ||
    upper.startsWith('YOUR_') ||
    /^<[^>]+>$/.test(val)
  ) {
    return '';
  }

  return val;
}

function resolveFirstEnv(
  candidates: readonly string[],
): { name: string | null; value: string } {
  loadServerEnvFiles();
  for (const name of candidates) {
    const cleaned = cleanEnvValue(process.env[name]);
    if (cleaned) {
      return { name, value: cleaned };
    }
  }
  return { name: null, value: '' };
}

export function getYouTubeApiKey(): string {
  return resolveFirstEnv(YOUTUBE_API_KEY_CANDIDATES).value;
}

export function getYouTubeApiKeySource(): string | null {
  return resolveFirstEnv(YOUTUBE_API_KEY_CANDIDATES).name;
}

export function isYouTubeApiKeyConfigured(): boolean {
  return Boolean(getYouTubeApiKey());
}

export function getSupabaseUrl(): string {
  const { value } = resolveFirstEnv(SUPABASE_URL_CANDIDATES);
  if (!value) return '';
  const stripped = value.replace(/\/+$/, '');
  try {
    const parsed = new URL(stripped);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function getSupabaseSecretKey(): string {
  return resolveFirstEnv(SUPABASE_SECRET_KEY_CANDIDATES).value;
}

export function getSupabaseEnvSource(): {
  urlVar: string | null;
  keyVar: string | null;
  urlValid: boolean;
  missing: string[];
} {
  const rawUrl = resolveFirstEnv(SUPABASE_URL_CANDIDATES);
  const validUrl = getSupabaseUrl();
  const key = resolveFirstEnv(SUPABASE_SECRET_KEY_CANDIDATES);

  const missing: string[] = [];
  if (!validUrl) missing.push('SUPABASE_URL');
  if (!key.value) missing.push('SUPABASE_SECRET_KEY');

  return {
    urlVar: validUrl ? rawUrl.name : null,
    keyVar: key.name,
    urlValid: Boolean(validUrl),
    missing,
  };
}

export function getGeminiApiKey(): string {
  return resolveFirstEnv(GEMINI_API_KEY_CANDIDATES).value;
}

export function getGeminiApiKeySource(): string | null {
  return resolveFirstEnv(GEMINI_API_KEY_CANDIDATES).name;
}

export function isGeminiApiKeyConfigured(): boolean {
  return Boolean(getGeminiApiKey());
}

export function getJamendoClientId(): string {
  return resolveFirstEnv(JAMENDO_CLIENT_ID_CANDIDATES).value;
}

export interface SafeEnvDiagnostics {
  envFiles: {
    dotEnvExists: boolean;
    dotEnvLocalExists: boolean;
  };
  youtube: {
    configured: boolean;
    matchedVar: string | null;
    checkedVars: string[];
  };
  supabase: {
    configured: boolean;
    urlVar: string | null;
    keyVar: string | null;
    missingVars: string[];
    checkedUrlVars: string[];
    checkedKeyVars: string[];
  };
  gemini: {
    configured: boolean;
    matchedVar: string | null;
    checkedVars: string[];
  };
  jamendo: {
    configured: boolean;
  };
}

/**
 * Returns strictly boolean configuration status and matched/checked variable NAMES.
 * Never returns secret values, substrings, lengths, or hashes.
 */
export function getSafeEnvDiagnostics(): SafeEnvDiagnostics {
  const files = loadServerEnvFiles();
  const ytSource = getYouTubeApiKeySource();
  const supaSource = getSupabaseEnvSource();
  const geminiSource = getGeminiApiKeySource();

  return {
    envFiles: {
      dotEnvExists: files.dotEnvExists,
      dotEnvLocalExists: files.dotEnvLocalExists,
    },
    youtube: {
      configured: Boolean(ytSource),
      matchedVar: ytSource,
      checkedVars: [...YOUTUBE_API_KEY_CANDIDATES],
    },
    supabase: {
      configured: Boolean(supaSource.urlVar && supaSource.keyVar),
      urlVar: supaSource.urlVar,
      keyVar: supaSource.keyVar,
      missingVars: supaSource.missing,
      checkedUrlVars: [...SUPABASE_URL_CANDIDATES],
      checkedKeyVars: [...SUPABASE_SECRET_KEY_CANDIDATES],
    },
    gemini: {
      configured: Boolean(geminiSource),
      matchedVar: geminiSource,
      checkedVars: [...GEMINI_API_KEY_CANDIDATES],
    },
    jamendo: {
      configured: Boolean(getJamendoClientId()),
    },
  };
}

export function resetEnvLoaderForTests(): void {
  envFilesLoaded = false;
  envFilesSnapshot = {
    dotEnvExists: false,
    dotEnvLocalExists: false,
    loadedPaths: [],
  };
}
