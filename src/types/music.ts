export type PlaybackAvailability =
  | 'full'
  | 'preview'
  | 'embed_only'
  | 'region_restricted'
  | 'unavailable'
  | 'local_synth_demo';

export interface ProviderCapabilities {
  supportsSearchTracks: boolean;
  supportsSearchArtists: boolean;
  supportsSearchAlbums: boolean;
  supportsFullPlayback: boolean;
  supportsPreviewPlayback: boolean;
  supportsOfflineDownloads: boolean;
  supportsSynchronizedRooms: boolean;
  requiresUserAuth: boolean;
  attributionRequired: boolean;
}

export interface ProviderStatusInfo {
  id: string;
  name: string;
  configured: boolean;
  availability: 'connected' | 'not_configured' | 'error';
  capabilities: ProviderCapabilities;
  message: string;
  documentationUrl?: string;
}

export interface Track {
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
  availability: PlaybackAvailability;
  streamUrl?: string;
  licenseInfo?: string;
  attribution?: string;
  accentColor?: string;
  isDemoSynth?: boolean;
  synthFrequency?: number;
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
}

export interface Artist {
  id: string;
  providerId: string;
  providerArtistId: string;
  name: string;
  artworkUrl?: string;
  genres: string[];
  attribution?: string;
}

export interface Album {
  id: string;
  providerId: string;
  providerAlbumId: string;
  title: string;
  artist: string;
  artworkUrl?: string;
  releaseYear?: number;
  trackCount?: number;
}

export interface PlaybackInfo {
  trackId: string;
  providerId: string;
  availability: PlaybackAvailability;
  streamUrl?: string;
  expiresAt?: string;
  restrictionReason?: string;
  attribution?: string;
}

export interface Playlist {
  id: string;
  title: string;
  description: string;
  ownerId: string;
  isPublic: boolean;
  createdAt: string;
  updatedAt: string;
  trackIds: string[];
  source: 'user' | 'ai_draft' | 'shared';
}

export type RepeatMode = 'off' | 'all' | 'one';

export type EqPresetId = 'flat' | 'warm' | 'bass_boost' | 'vocal' | 'late_night' | 'bright';

export interface EqSettings {
  preset: EqPresetId;
  bassDb: number;   // -12 to +12
  midDb: number;    // -12 to +12
  trebleDb: number; // -12 to +12
}
