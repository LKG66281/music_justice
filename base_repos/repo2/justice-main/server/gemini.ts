import { GoogleGenAI } from '@google/genai';

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey: string | null = null;

function resolveApiKey(): string | null {
  const musicKey = process.env.MUSIC_API_KEY?.trim();
  if (musicKey) return musicKey;
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (geminiKey) return geminiKey;
  return null;
}

export function isGeminiConfigured(): boolean {
  return Boolean(resolveApiKey());
}

export function getActiveAiKeySource(): 'MUSIC_API_KEY' | 'GEMINI_API_KEY' | null {
  if (process.env.MUSIC_API_KEY?.trim()) return 'MUSIC_API_KEY';
  if (process.env.GEMINI_API_KEY?.trim()) return 'GEMINI_API_KEY';
  return null;
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = resolveApiKey();
  if (!apiKey) {
    throw new Error('MUSIC_API_KEY (or GEMINI_API_KEY) is not configured in the server environment.');
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}
