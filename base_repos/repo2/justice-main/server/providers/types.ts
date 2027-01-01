import type {
  Album,
  Artist,
  PlaybackInfo,
  ProviderCapabilities,
  Track,
} from '../../src/types/music.ts';

export interface SearchResult<T> {
  items: T[];
  total: number;
  providerId: string;
  page: number;
  hasMore: boolean;
}

export interface MusicProviderAdapter {
  readonly id: string;
  readonly name: string;
  readonly documentationUrl?: string;
  readonly capabilities: ProviderCapabilities;

  isConfigured(): boolean;
  searchTracks(query: string, limit?: number, page?: number): Promise<SearchResult<Track>>;
  searchArtists(query: string, limit?: number, page?: number): Promise<SearchResult<Artist>>;
  searchAlbums(query: string, limit?: number, page?: number): Promise<SearchResult<Album>>;
  getTrack(providerTrackId: string): Promise<Track | null>;
  getPlaybackInfo(providerTrackId: string, regionCode?: string): Promise<PlaybackInfo>;
  checkAvailability(providerTrackId: string, regionCode?: string): Promise<boolean>;
}
