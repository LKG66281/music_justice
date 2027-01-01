export type ListeningEventType =
  | 'track_started'
  | 'track_completed'
  | 'track_skipped'
  | 'track_replayed'
  | 'track_liked'
  | 'track_disliked'
  | 'playlist_added'
  | 'playlist_removed'
  | 'search_performed';

export interface ListeningEvent {
  id: string;
  userId: string;
  providerId: string;
  trackId: string;
  eventType: ListeningEventType;
  timestamp: string;
  progressSec?: number;
  durationSec?: number;
  genre?: string;
  artist?: string;
  mood?: string;
  query?: string;
  playlistTitle?: string;
  trackTitle?: string;
}

export interface UserMusicPreferenceProfile {
  preferredGenres: Array<{ name: string; weight: number }>;
  frequentArtists: Array<{ name: string; weight: number }>;
  preferredMoods: Array<{ name: string; weight: number }>;
  avgCompletionRate: number;
  skipRate: number;
  totalEvents: number;
  lastUpdated: string;
}

export interface RecommendationReason {
  trackId: string;
  score: number;
  reason: string;
}
