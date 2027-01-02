import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  cleanEnvValue,
  getGeminiApiKey,
  getSafeEnvDiagnostics,
  getSupabaseEnvSource,
  getSupabaseSecretKey,
  getSupabaseUrl,
  getYouTubeApiKey,
  getYouTubeApiKeySource,
  loadServerEnvFiles,
} from './env.ts';

async function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => void | Promise<void>,
) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('cleanEnvValue strips whitespace, wrapping quotes, and rejects placeholders', () => {
  assert.equal(cleanEnvValue('  "AIzaSyTest123"  '), 'AIzaSyTest123');
  assert.equal(cleanEnvValue(" 'my-secret-value' "), 'my-secret-value');
  assert.equal(cleanEnvValue('""'), '');
  assert.equal(cleanEnvValue('MY_GEMINI_API_KEY'), '');
  assert.equal(cleanEnvValue('YOUR_API_KEY_HERE'), '');
  assert.equal(cleanEnvValue('undefined'), '');
  assert.equal(cleanEnvValue('null'), '');
  assert.equal(cleanEnvValue('true'), '');
  assert.equal(cleanEnvValue('<insert-key>'), '');
});

test('YouTube, Supabase, and Gemini getters resolve aliases cleanly', async () => {
  await withEnv(
    {
      YOUTUBE_API_KEY: '"MY_YOUTUBE_KEY"',
      YOUTUBE_DATA_API_KEY: undefined,
      YT_API_KEY: '  "yt-alias-key-999"  ',
      GOOGLE_YOUTUBE_API_KEY: undefined,
      VITE_YOUTUBE_API_KEY: undefined,
      SUPABASE_URL: 'https://demo-proj.supabase.co///',
      SUPABASE_SECRET_KEY: undefined,
      SUPABASE_SERVICE_ROLE_KEY: "'sb-role-secret-456'",
      SUPABASE_SERVICE_KEY: undefined,
      GEMINI_API_KEY: 'MY_GEMINI_API_KEY',
      MUSIC_API_KEY: 'music-gemini-key-789',
    },
    () => {
      assert.equal(getYouTubeApiKey(), 'yt-alias-key-999');
      assert.equal(getYouTubeApiKeySource(), 'YT_API_KEY');
      assert.equal(getSupabaseUrl(), 'https://demo-proj.supabase.co');
      assert.equal(getSupabaseSecretKey(), 'sb-role-secret-456');
      assert.deepEqual(getSupabaseEnvSource(), {
        urlVar: 'SUPABASE_URL',
        keyVar: 'SUPABASE_SERVICE_ROLE_KEY',
        urlValid: true,
        missing: [],
      });
      assert.equal(getGeminiApiKey(), 'music-gemini-key-789');

      const diag = getSafeEnvDiagnostics();
      const serialized = JSON.stringify(diag);
      assert.equal(diag.youtube.configured, true);
      assert.equal(diag.youtube.matchedVar, 'YT_API_KEY');
      assert.equal(diag.supabase.configured, true);
      assert.equal(diag.supabase.keyVar, 'SUPABASE_SERVICE_ROLE_KEY');
      // Guarantee diagnostics NEVER leak secret values
      assert.equal(serialized.includes('yt-alias-key-999'), false);
      assert.equal(serialized.includes('sb-role-secret-456'), false);
      assert.equal(serialized.includes('music-gemini-key-789'), false);
    },
  );
});

test('loadServerEnvFiles loads .env.local and .env without overriding existing process.env', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kova-env-test-'));
  const prevTestVarA = process.env.TEST_ENV_LOADER_A;
  const prevTestVarB = process.env.TEST_ENV_LOADER_B;
  try {
    fs.writeFileSync(
      path.join(tmpDir, '.env.local'),
      'TEST_ENV_LOADER_A="from_local"\nTEST_ENV_LOADER_B="from_local"\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmpDir, '.env'),
      'TEST_ENV_LOADER_A="from_dotenv"\n',
      'utf8',
    );
    process.env.TEST_ENV_LOADER_B = 'from_runtime';
    delete process.env.TEST_ENV_LOADER_A;

    const info = loadServerEnvFiles({ cwd: tmpDir, force: true });
    assert.equal(info.dotEnvExists, true);
    assert.equal(info.dotEnvLocalExists, true);
    assert.equal(process.env.TEST_ENV_LOADER_A, 'from_local');
    assert.equal(process.env.TEST_ENV_LOADER_B, 'from_runtime');
  } finally {
    if (prevTestVarA === undefined) delete process.env.TEST_ENV_LOADER_A;
    else process.env.TEST_ENV_LOADER_A = prevTestVarA;
    if (prevTestVarB === undefined) delete process.env.TEST_ENV_LOADER_B;
    else process.env.TEST_ENV_LOADER_B = prevTestVarB;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
