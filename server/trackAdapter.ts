import type { ArtistProfile, LiveAlbumCard, Track as KovaTrack } from './kova/types.ts';

export type JusticePlaybackAvailability =
  | 'full'
  | 'preview'
  | 'embed_only'
  | 'region_restricted'
  | 'unavailable'
  | 'local_synth_demo';

export interface JusticeTrack {
  id: string;
  providerId: string;
  providerTrackId: string;
  title: string;
  artist: string;
  album: string;
  artworkUrl?: string;
  durationSec: number;
  genre?: string;
  releaseYear?: number;
  mood?: string;
  availability: JusticePlaybackAvailability;
  streamUrl?: string;
  licenseInfo?: string;
  attribution?: string;
  accentColor?: string;
  isDemoSynth?: boolean;
  isLive?: boolean;
  country?: string;
  bitrateKbps?: number;
  tags?: string[];
  isRemix?: boolean;
  trackType?: 'normal' | 'remix';
  songName?: string;
  aiVerified?: boolean;
  version?: string;
  description?: string;
  youtubeVideoId?: string;
  directFullAudioUrl?: string;
}

export interface JusticeArtist {
  id: string;
  providerId: string;
  providerArtistId: string;
  name: string;
  artworkUrl?: string;
  genres: string[];
  attribution?: string;
}

export interface JusticeAlbum {
  id: string;
  providerId: string;
  providerAlbumId: string;
  title: string;
  artist: string;
  artworkUrl?: string;
  releaseYear?: number;
  trackCount?: number;
}

const ACCENT_PALETTE = [
  '#FF2A3B',
  '#E85D3F',
  '#D946EF',
  '#38BDF8',
  '#10B981',
  '#F59E0B',
  '#F43F5E',
];

function hashSeed(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i++) {
    h = (h * 31 + input.charCodeAt(i)) >>> 0;
  }
  return h;
}

export function pickAccentForTrack(seed: string): string {
  return ACCENT_PALETTE[hashSeed(seed || 'music') % ACCENT_PALETTE.length];
}

export function detectProviderIdFromKovaTrack(track: KovaTrack): string {
  const idLower = (track.id || '').toLowerCase();
  if (idLower.startsWith('js-') || idLower.startsWith('saavn') || idLower.startsWith('jiosaavn')) return 'jiosaavn';
  if (idLower.startsWith('audius')) return 'audius';
  if (idLower.startsWith('archive')) return 'archive';
  if (idLower.startsWith('jamendo')) return 'jamendo';
  if (idLower.startsWith('sc_') || idLower.startsWith('sc-') || idLower.startsWith('soundcloud')) return 'soundcloud';
  if (idLower.startsWith('bk-dz-') || idLower.startsWith('dz_') || idLower.startsWith('deezer')) return 'deezer';
  if (idLower.startsWith('bk-it-') || idLower.startsWith('it_') || idLower.startsWith('itunes')) return 'itunes';
  if (idLower.startsWith('yt_') || idLower.startsWith('ytm-') || idLower.startsWith('youtube')) return 'youtube';
  if (track.source === 'soundcloud') return 'soundcloud';
  if (track.source === 'youtube' || track.youtubeVideoId) return 'youtube';
  if (track.source === 'spotify') return 'kova';
  return 'kova';
}

export function proxyAudioUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/audio-proxy')) return trimmed;
  if (trimmed.startsWith('https://')) {
    return `/api/audio-proxy?url=${encodeURIComponent(trimmed)}`;
  }
  return trimmed;
}

export function isAbsoluteArtworkUrl(url?: string): boolean {
  if (!url) return false;
  return url.startsWith('https://') || url.startsWith('http://');
}

export function kovaTrackToJusticeTrack(track: KovaTrack): JusticeTrack {
  const providerId = detectProviderIdFromKovaTrack(track);
  const directCandidate = (track.directFullAudioUrl || '').trim();
  const rawStream = (track.streamUrl || '').trim();
  const hasDirectHttps = directCandidate.startsWith('https://');
  const hasRawStreamHttps = rawStream.startsWith('https://');
  const isYtEmbed = Boolean(track.youtubeVideoId && !hasDirectHttps && !hasRawStreamHttps);

  let availability: JusticePlaybackAvailability = 'full';
  let streamUrl: string | undefined;
  let attribution = 'Powered by KOVA multi-source engine';

    if (hasDirectHttps) {
      availability = 'full';
      streamUrl = proxyAudioUrl(directCandidate);
      attribution =
        providerId === 'jiosaavn'
          ? 'Full stream via KOVA · JioSaavn'
          : providerId === 'soundcloud'
          ? 'Full stream via KOVA · SoundCloud'
          : 'Full stream via KOVA';
    } else if (isYtEmbed && track.youtubeVideoId) {
      availability = 'embed_only';
      streamUrl = `https://www.youtube.com/embed/${track.youtubeVideoId}`;
      attribution = 'Music via KOVA · YouTube';
    } else if (hasRawStreamHttps && !rawStream.includes('/audio-proxy')) {
      // Deezer/iTunes previews are ~30s, so mark full-length resolver route in PlayerContext
      availability = providerId === 'audius' || providerId === 'jiosaavn' || providerId === 'archive' || providerId === 'soundcloud' ? 'full' : 'full';
      streamUrl = proxyAudioUrl(rawStream);
      attribution =
        providerId === 'audius'
          ? 'Full stream via KOVA · Audius'
          : providerId === 'archive'
          ? 'Full stream via KOVA · Archive.org'
          : providerId === 'soundcloud'
          ? 'Full stream via KOVA · SoundCloud'
          : 'Stream via KOVA · Auto-resolves full audio';
    } else if (rawStream.startsWith('/api/')) {
      availability = 'full';
      streamUrl = rawStream;
    } else {
      // No pre-bound stream URL yet: mark as 'full' so PlayerContext resolves via /api/full-audio on play!
      availability = 'full';
      streamUrl = '';
      if (providerId === 'soundcloud') {
        attribution = 'Music via KOVA · SoundCloud';
      }
    }

  const titleLower = (track.title || '').toLowerCase();
  const isRemix = /\b(remix|flip|mashup|edit|rework|slowed|reverb|lofi|lo-fi)\b/.test(titleLower);
  const safeId = track.id && track.id.trim()
    ? track.id.trim().slice(0, 160)
    : `${providerId}_${hashSeed(`${track.title}|${track.artist}`).toString(36)}`;
  const providerTrackId = (
    track.youtubeVideoId ||
    safeId.replace(/^(jiosaavn|saavn|audius|archive|jamendo|soundcloud|sc|deezer|dz|itunes|it|youtube|ytm|yt)[_-]/i, '') ||
    safeId
  ).slice(0, 160);

  return {
    id: safeId,
    providerId: isYtEmbed ? 'youtube' : providerId,
    providerTrackId,
    title: (track.title || 'Untitled').trim(),
    artist: (track.artist || 'Unknown Artist').trim(),
    album: (track.album || (providerId === 'soundcloud' ? 'SoundCloud' : 'Single')).trim(),
    artworkUrl: isAbsoluteArtworkUrl(track.coverUrl) ? track.coverUrl : undefined,
    durationSec: Number.isFinite(track.durationSec) && track.durationSec > 0 ? Math.round(track.durationSec) : 0,
    genre: track.genre || undefined,
    releaseYear: track.year > 1900 ? track.year : undefined,
    availability,
    streamUrl,
    attribution,
    accentColor: pickAccentForTrack(safeId),
    isDemoSynth: false,
    isLive: false,
    bitrateKbps: track.bitrateKbps || (track.codec === 'FLAC' ? 1411 : 320),
    isRemix,
    tags: Array.isArray(track.tags) && track.tags.length > 0 ? track.tags : undefined,
    licenseInfo: isYtEmbed
      ? 'Official embedded YouTube Music player'
      : `KOVA ${track.codec || 'AAC'} · ${track.bitrateKbps || 320} kbps`,
    youtubeVideoId: track.youtubeVideoId,
    directFullAudioUrl: hasDirectHttps ? directCandidate : undefined,
  };
}

export function kovaArtistToJusticeArtist(artist: ArtistProfile): JusticeArtist {
  const providerId = artist.source === 'youtube_music' ? 'youtube' : artist.source;
  return {
    id: artist.id,
    providerId,
    providerArtistId: artist.id,
    name: artist.name,
    artworkUrl: isAbsoluteArtworkUrl(artist.imageUrl) ? artist.imageUrl : undefined,
    genres: artist.genre ? [artist.genre] : ['Music'],
    attribution: artist.monthlyLabel || `Artist via KOVA · ${artist.source}`,
  };
}

export function kovaAlbumToJusticeAlbum(album: LiveAlbumCard): JusticeAlbum {
  const providerId = album.source === 'youtube_music' ? 'youtube' : album.source;
  return {
    id: album.id,
    providerId,
    providerAlbumId: album.id,
    title: album.title,
    artist: album.artist,
    artworkUrl: isAbsoluteArtworkUrl(album.coverUrl) ? album.coverUrl : undefined,
    releaseYear: album.year > 1900 ? album.year : undefined,
    trackCount: album.trackCount || album.tracks?.length || undefined,
  };
}

export interface RadioBrowserStationRaw {
  stationuuid?: string;
  name?: string;
  url_resolved?: string;
  url?: string;
  favicon?: string;
  tags?: string;
  country?: string;
  bitrate?: number;
}

export function radioStationToJusticeTrack(st: RadioBrowserStationRaw): JusticeTrack | null {
  const stream = (st.url_resolved || st.url || '').trim();
  if (!stream.startsWith('https://')) return null;
  const uuid = (st.stationuuid || '').trim();
  if (!uuid) return null;
  const name = (st.name || 'Live Radio').trim().slice(0, 120);
  const firstTag = (st.tags || '').split(',').map((s) => s.trim()).filter(Boolean)[0] || 'Radio';
  return {
    id: `radio_${uuid}`,
    providerId: 'radio',
    providerTrackId: uuid,
    title: name,
    artist: st.country ? `Live Radio · ${st.country}` : 'Live Radio Broadcast',
    album: firstTag.charAt(0).toUpperCase() + firstTag.slice(1),
    artworkUrl: st.favicon && st.favicon.startsWith('https://') ? st.favicon : undefined,
    durationSec: 0,
    genre: firstTag,
    availability: 'full',
    streamUrl: stream,
    attribution: 'Live Radio Browser Directory',
    accentColor: pickAccentForTrack(uuid),
    isLive: true,
    isDemoSynth: false,
    country: st.country || undefined,
    bitrateKbps: Number(st.bitrate) > 0 ? Number(st.bitrate) : 128,
  };
}

export function paginateSlice<T>(items: T[], page: number, limit: number): {
  items: T[];
  total: number;
  page: number;
  hasMore: boolean;
} {
  const safePage = Math.max(1, Math.floor(Number.isFinite(page) ? page : 1));
  const safeLimit = Math.max(1, Math.min(60, Math.floor(Number.isFinite(limit) ? limit : 20)));
  const start = (safePage - 1) * safeLimit;
  const sliced = items.slice(start, start + safeLimit);
  return {
    items: sliced,
    total: items.length,
    page: safePage,
    hasMore: start + safeLimit < items.length,
  };
}
