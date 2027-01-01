import type { ProviderStatusInfo } from '../../src/types/music.ts';
import { AudiusProviderAdapter } from './audius.ts';
import { InternetArchiveProviderAdapter } from './internetArchive.ts';
import { JamendoProviderAdapter } from './jamendo.ts';
import { RadioBrowserProviderAdapter } from './radioBrowser.ts';
import { YouTubeProviderAdapter } from './youtube.ts';
import type { MusicProviderAdapter } from './types.ts';

/**
 * Modular provider registry.
 * Zero-key full-length sources:
 * - Audius Public API (independent artists & playlists)
 * - Internet Archive Audio (public domain, live concerts, classical/jazz/folk)
 * - Radio Browser Live (global HTTPS live music radio)
 * Optional server-key sources (configured via AI Studio Secrets):
 * - Jamendo Music API (JAMENDO_CLIENT_ID)
 * - YouTube Data API v3 (YOUTUBE_API_KEY — official embedded player only)
 */
class MusicProviderRegistry {
  private adapters = new Map<string, MusicProviderAdapter>();

  register(adapter: MusicProviderAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  getActive(): MusicProviderAdapter[] {
    return Array.from(this.adapters.values()).filter((adapter) => adapter.isConfigured());
  }

  getById(id: string): MusicProviderAdapter | undefined {
    return this.adapters.get(id);
  }

  listStatuses(): ProviderStatusInfo[] {
    return Array.from(this.adapters.values()).map((adapter) => ({
      id: adapter.id,
      name: adapter.name,
      configured: adapter.isConfigured(),
      availability: adapter.isConfigured() ? 'connected' : 'not_configured',
      capabilities: adapter.capabilities,
      message: !adapter.isConfigured()
        ? adapter.id === 'jamendo'
          ? 'Set JAMENDO_CLIENT_ID in Secrets to enable Jamendo full-length streaming.'
          : adapter.id === 'youtube'
          ? 'Set YOUTUBE_API_KEY in Secrets to enable official YouTube embedded playback.'
          : 'Not configured.'
        : adapter.id === 'radio'
        ? 'Live HTTPS radio stations active.'
        : adapter.id === 'youtube'
        ? 'Official YouTube embedded player active.'
        : 'Full-length streaming active.',
      documentationUrl: adapter.documentationUrl,
    }));
  }
}

export const providerRegistry = new MusicProviderRegistry();
export const audiusProvider = new AudiusProviderAdapter();
export const archiveProvider = new InternetArchiveProviderAdapter();
export const radioProvider = new RadioBrowserProviderAdapter();
export const jamendoProvider = new JamendoProviderAdapter();
export const youtubeProvider = new YouTubeProviderAdapter();

providerRegistry.register(audiusProvider);
providerRegistry.register(jamendoProvider);
providerRegistry.register(youtubeProvider);
providerRegistry.register(archiveProvider);
providerRegistry.register(radioProvider);
