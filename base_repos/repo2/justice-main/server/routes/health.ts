import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { isGeminiConfigured } from '../gemini.ts';
import { providerRegistry } from '../providers/registry.ts';

export const healthRouter = Router();

function isFirebaseConfigPresent(): boolean {
  if (process.env.VITE_FIREBASE_PROJECT_ID?.trim() && process.env.VITE_FIREBASE_API_KEY?.trim()) {
    return true;
  }
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return false;
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return Boolean(raw?.projectId && raw?.firestoreDatabaseId);
  } catch {
    return false;
  }
}

healthRouter.get('/health', (_req, res) => {
  res.json({
    ok: true,
    timestamp: new Date().toISOString(),
    integrations: {
      geminiConfigured: isGeminiConfigured(),
      musicProvidersConfigured: providerRegistry.getActive().length,
      firebaseConfigured: isFirebaseConfigPresent(),
    },
  });
});
