import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { Request } from 'express';
import {
  getFirebaseServerConfig,
  resetAdminAuthConfigCacheForTests,
  verifyAdminRequest,
} from './adminAuth.ts';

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
  resetAdminAuthConfigCacheForTests();
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetAdminAuthConfigCacheForTests();
  }
}

test('getFirebaseServerConfig preserves named firestoreDatabaseId from firebase-applet-config.json', async () => {
  const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
  const fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
    projectId: string;
    firestoreDatabaseId: string;
  };

  await withEnv(
    {
      FIREBASE_PROJECT_ID: undefined,
      VITE_FIREBASE_PROJECT_ID: undefined,
      FIREBASE_API_KEY: undefined,
      VITE_FIREBASE_API_KEY: undefined,
      FIREBASE_DATABASE_ID: undefined,
      VITE_FIREBASE_DATABASE_ID: undefined,
      VITE_FIREBASE_FIRESTORE_DATABASE_ID: undefined,
    },
    () => {
      const resolved = getFirebaseServerConfig();
      assert.equal(resolved.projectId, fileCfg.projectId);
      assert.equal(resolved.firestoreDatabaseId, fileCfg.firestoreDatabaseId);
      assert.notEqual(resolved.firestoreDatabaseId, '(default)');
    },
  );
});

test('getFirebaseServerConfig honors explicit FIREBASE_DATABASE_ID override', async () => {
  await withEnv(
    {
      FIREBASE_DATABASE_ID: ' "custom-prod-db" ',
      VITE_FIREBASE_DATABASE_ID: undefined,
      VITE_FIREBASE_FIRESTORE_DATABASE_ID: undefined,
    },
    () => {
      const resolved = getFirebaseServerConfig();
      assert.equal(resolved.firestoreDatabaseId, 'custom-prod-db');
    },
  );
});

test('verifyAdminRequest queries the configured named Firestore database and authorizes admin/lkg usernames', async () => {
  const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
  const fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
    firestoreDatabaseId: string;
  };
  const requestedUrls: string[] = [];
  const origFetch = globalThis.fetch;

  await withEnv(
    {
      FIREBASE_DATABASE_ID: undefined,
      VITE_FIREBASE_DATABASE_ID: undefined,
      VITE_FIREBASE_FIRESTORE_DATABASE_ID: undefined,
      ADMIN_EMAILS: undefined,
    },
    async () => {
      globalThis.fetch = (async (input: URL | RequestInfo) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('identitytoolkit.googleapis.com')) {
          return new Response(
            JSON.stringify({
              users: [{ localId: 'uid_lkg_123', email: 'test@example.com', emailVerified: true }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('firestore.googleapis.com')) {
          return new Response(
            JSON.stringify({
              fields: {
                username: { stringValue: 'LKG' },
                usernameLower: { stringValue: 'lkg' },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch;

      try {
        const fakeReq = { headers: { authorization: 'Bearer valid-test-token' } } as Request;
        const result = await verifyAdminRequest(fakeReq);
        assert.equal(result.ok, true);
        if (result.ok) {
          assert.equal(result.username, 'lkg');
        }
        const firestoreUrl = requestedUrls.find((u) => u.includes('firestore.googleapis.com'));
        assert.ok(firestoreUrl);
        assert.ok(
          firestoreUrl.includes(`/databases/${encodeURIComponent(fileCfg.firestoreDatabaseId)}/documents/users/uid_lkg_123`),
          `Expected named DB URL, got: ${firestoreUrl}`,
        );
      } finally {
        globalThis.fetch = origFetch;
      }
    },
  );
});

test('verifyAdminRequest returns clear 404 message naming the queried database when profile is missing', async () => {
  const origFetch = globalThis.fetch;
  await withEnv(
    {
      FIREBASE_DATABASE_ID: 'my-named-db',
      ADMIN_EMAILS: undefined,
    },
    async () => {
      globalThis.fetch = (async (input: URL | RequestInfo) => {
        const url = String(input);
        if (url.includes('identitytoolkit.googleapis.com')) {
          return new Response(
            JSON.stringify({
              users: [{ localId: 'uid_missing', email: 'missing@example.com', emailVerified: true }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      try {
        const fakeReq = { headers: { authorization: 'Bearer valid-test-token' } } as Request;
        const result = await verifyAdminRequest(fakeReq);
        assert.equal(result.ok, false);
        if (!result.ok) {
          assert.equal(result.status, 403);
          assert.match(result.error, /my-named-db/);
          assert.match(result.error, /not found/i);
        }
      } finally {
        globalThis.fetch = origFetch;
      }
    },
  );
});
