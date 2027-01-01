import { resolveApiUrl } from './apiOrigin';
import {
  canUseOnDeviceYtDlp,
  isAndroidYtDlpAvailable,
  recordOnDeviceYtDlpFailure,
  resolveAndroidYtDlpAudioUrl,
} from './androidYtDlpBridge';
import type { Track } from '../types/music';

export type StreamResolutionSource =
  | 'direct_stream'
  | 'android_ytdlp'
  | 'server_ytdlp'
  | 'youtube_embed'
  | 'none';

export interface StreamResolutionRequest {
  track: Track;
  preferredDirectUrl?: string | null;
  primaryVideoId?: string | null;
  durationSec?: number | null;
  /**
   * Explicitly reported by `/api/client-config`. Defaults to false on web so
   * server-side yt-dlp is never invoked unless explicitly enabled.
   */
  serverYtDlpEnabled?: boolean;
  /** Optional guard so stale async resolutions abort cleanly if the user skipped tracks. */
  isCancelled?: () => boolean;
}

export interface StreamResolutionResult {
  source: StreamResolutionSource;
  track: Track | null;
  isAndroidYtDlp?: boolean;
  isEmbedFallback?: boolean;
  videoId?: string;
  durationSec?: number;
  error?: string;
}

export interface StreamResolverAdapter {
  readonly id: StreamResolutionSource;
  canHandle(req: StreamResolutionRequest): boolean;
  resolve(req: StreamResolutionRequest): Promise<StreamResolutionResult | null>;
}

/**
 * Tier 1: Direct playable audio stream (SoundCloud, JioSaavn, Audius, Jamendo, Radio, etc.).
 */
export const DirectStreamResolver: StreamResolverAdapter = {
  id: 'direct_stream',
  canHandle(req) {
    return Boolean(req.preferredDirectUrl && req.preferredDirectUrl.trim());
  },
  async resolve(req) {
    const streamUrl = (req.preferredDirectUrl || '').trim();
    if (!streamUrl) return null;
    const durationSec =
      req.durationSec && req.durationSec > 0
        ? Math.round(req.durationSec)
        : req.track.durationSec;
    return {
      source: 'direct_stream',
      durationSec,
      track: {
        ...req.track,
        streamUrl,
        availability: 'full',
        durationSec,
      },
    };
  },
};

/**
 * Tier 2 (Android APK only): On-device yt-dlp stream resolver via native bridge.
 * Inactive automatically on web browsers; activates cleanly when wrapped in the
 * Android APK without changing search, queue, or player state logic.
 */
export const AndroidYtDlpResolver: StreamResolverAdapter = {
  id: 'android_ytdlp',
  canHandle(req) {
    return Boolean(
      req.primaryVideoId && isAndroidYtDlpAvailable() && canUseOnDeviceYtDlp(),
    );
  },
  async resolve(req) {
    const videoId = (req.primaryVideoId || '').trim();
    if (!videoId) return null;
    try {
      const res = await resolveAndroidYtDlpAudioUrl({
        videoId,
        query: `${req.track.title} ${req.track.artist}`.trim(),
        title: req.track.title,
        artist: req.track.artist,
        durationSec: req.track.durationSec,
      });
      if (req.isCancelled?.()) return null;
      if (res.url) {
        return {
          source: 'android_ytdlp',
          isAndroidYtDlp: true,
          videoId,
          track: {
            ...req.track,
            streamUrl: res.url,
            availability: 'full',
          },
        };
      }
      recordOnDeviceYtDlpFailure(res.error || 'android_resolve_failed');
      return null;
    } catch {
      if (req.isCancelled?.()) return null;
      recordOnDeviceYtDlpFailure('android_resolve_exception');
      return null;
    }
  },
};

/**
 * Tier 3 (Disabled on web by default): Server-side yt-dlp endpoint.
 * Only attempted if the backend explicitly sets `serverYtDlpEnabled: true`
 * (via `ENABLE_SERVER_YTDLP=1`).
 */
export const ServerYtDlpResolver: StreamResolverAdapter = {
  id: 'server_ytdlp',
  canHandle(req) {
    return Boolean(req.primaryVideoId && req.serverYtDlpEnabled === true);
  },
  async resolve(req) {
    const videoId = (req.primaryVideoId || '').trim();
    if (!videoId || req.serverYtDlpEnabled !== true) return null;
    const ytParams = new URLSearchParams({
      videoId,
      title: req.track.title,
      artist: req.track.artist,
      duration: String(Math.round(req.track.durationSec || 0)),
    });
    return {
      source: 'server_ytdlp',
      videoId,
      track: {
        ...req.track,
        streamUrl: resolveApiUrl(`/api/ytdlp-audio?${ytParams.toString()}`),
        availability: 'full',
      },
    };
  },
};

/**
 * Tier 4 (Reliable web fallback): Official YouTube iframe embed player.
 */
export const YouTubeEmbedResolver: StreamResolverAdapter = {
  id: 'youtube_embed',
  canHandle(req) {
    return Boolean(req.primaryVideoId);
  },
  async resolve(req) {
    const videoId = (req.primaryVideoId || '').trim();
    if (!videoId) return null;
    return {
      source: 'youtube_embed',
      isEmbedFallback: true,
      videoId,
      track: {
        ...req.track,
        providerId: 'youtube',
        providerTrackId: videoId,
        availability: 'embed_only',
        streamUrl: `https://www.youtube.com/embed/${videoId}`,
      },
    };
  },
};

export const DEFAULT_STREAM_RESOLVERS: readonly StreamResolverAdapter[] = [
  DirectStreamResolver,
  AndroidYtDlpResolver,
  ServerYtDlpResolver,
  YouTubeEmbedResolver,
];

/**
 * Modular playback resolver pipeline. Callers pass normalized track data and
 * optional server capability flags; search & queue layers never need to know
 * whether yt-dlp is disabled (web) or enabled (Android APK / opted-in host).
 */
export async function resolvePlaybackStream(
  req: StreamResolutionRequest,
  adapters: readonly StreamResolverAdapter[] = DEFAULT_STREAM_RESOLVERS,
): Promise<StreamResolutionResult> {
  for (const adapter of adapters) {
    if (req.isCancelled?.()) {
      return { source: 'none', track: null, error: 'cancelled' };
    }
    if (!adapter.canHandle(req)) continue;
    const result = await adapter.resolve(req);
    if (req.isCancelled?.()) {
      return { source: 'none', track: null, error: 'cancelled' };
    }
    if (result && result.track) {
      return result;
    }
  }
  return {
    source: 'none',
    track: null,
    error: 'no_playable_stream',
  };
}
