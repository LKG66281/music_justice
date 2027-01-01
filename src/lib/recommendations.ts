import type { Track } from '../types/music';
import type {
  ListeningEvent,
  ListeningEventType,
  RecommendationReason,
  UserMusicPreferenceProfile,
} from '../types/recommendations';
import { scoreTrackByMoodWeights, type TasteProfileData } from './tasteProfile';

/**
 * Explicit interaction weights for track suggestions.
 * Single plays stay light so sustained likes, replays, and completions shape the mix.
 */
export const EVENT_WEIGHTS: Record<ListeningEventType, number> = {
  track_liked: 5,
  track_replayed: 3.5,
  playlist_added: 3,
  track_completed: 2,
  track_started: 0.4,
  search_performed: 0.3,
  playlist_removed: -1,
  track_skipped: -1.5,
  track_disliked: -5,
};

export function buildPreferenceProfile(events: ListeningEvent[]): UserMusicPreferenceProfile {
  const genreScores = new Map<string, number>();
  const artistScores = new Map<string, number>();
  const moodScores = new Map<string, number>();

  let starts = 0;
  let completions = 0;
  let skips = 0;

  for (const event of events) {
    const weight = EVENT_WEIGHTS[event.eventType] ?? 0;

    if (event.eventType === 'track_started') starts += 1;
    if (event.eventType === 'track_completed') completions += 1;
    if (event.eventType === 'track_skipped') skips += 1;

    if (event.genre && event.genre !== 'Test Tone') {
      genreScores.set(event.genre, (genreScores.get(event.genre) ?? 0) + weight);
    }
    if (event.artist && event.artist !== 'Audio Engine Test Signal') {
      artistScores.set(event.artist, (artistScores.get(event.artist) ?? 0) + weight);
    }
    if (event.mood) {
      moodScores.set(event.mood, (moodScores.get(event.mood) ?? 0) + weight);
    }
  }

  const sortMap = (m: Map<string, number>) =>
    Array.from(m.entries())
      .filter(([, w]) => w > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name, weight]) => ({ name, weight: Number(weight.toFixed(2)) }));

  return {
    preferredGenres: sortMap(genreScores),
    frequentArtists: sortMap(artistScores),
    preferredMoods: sortMap(moodScores),
    avgCompletionRate: starts > 0 ? Math.min(1, completions / starts) : 0,
    skipRate: starts > 0 ? Math.min(1, skips / starts) : 0,
    totalEvents: events.length,
    lastUpdated: new Date().toISOString(),
  };
}

/**
 * Scores candidate catalogue tracks using listening history and proportional mood weights.
 */
export function rankCandidates(
  candidates: Track[],
  profile: UserMusicPreferenceProfile,
  tasteProfile?: TasteProfileData
): RecommendationReason[] {
  const genreLookup = new Map(profile.preferredGenres.map((g) => [g.name.toLowerCase(), g.weight]));
  const artistLookup = new Map(profile.frequentArtists.map((a) => [a.name.toLowerCase(), a.weight]));
  const moodLookup = new Map(profile.preferredMoods.map((m) => [m.name.toLowerCase(), m.weight]));

  return candidates
    .filter((track) => track.availability !== 'unavailable' && track.availability !== 'region_restricted')
    .map((track) => {
      let score = 0;
      const reasons: string[] = [];

      const gScore = track.genre ? genreLookup.get(track.genre.toLowerCase()) ?? 0 : 0;
      const aScore = artistLookup.get(track.artist.toLowerCase()) ?? 0;
      const mScore = track.mood ? moodLookup.get(track.mood.toLowerCase()) ?? 0 : 0;

      if (aScore > 0) {
        score += aScore * 1.4;
        reasons.push(`you frequently listen to ${track.artist}`);
      }
      if (gScore > 0) {
        score += gScore * 1.1;
        reasons.push(`you engage with ${track.genre}`);
      }
      if (mScore > 0) {
        score += mScore * 0.9;
        reasons.push(`it matches your ${track.mood?.toLowerCase()} mood preference`);
      }

      if (tasteProfile && tasteProfile.totalSignals > 0) {
        const moodShare = scoreTrackByMoodWeights(track, tasteProfile);
        if (moodShare > 0) {
          score += moodShare * 12;
          reasons.push('it aligns with your mood mix');
        }
      }

      return {
        trackId: track.id,
        score: Number(score.toFixed(2)),
        reason:
          reasons.length > 0
            ? `Suggested because ${reasons.slice(0, 2).join(' and ')}.`
            : 'Available in the connected catalogue.',
      };
    })
    .sort((a, b) => b.score - a.score);
}

/**
 * Gently biases a list of candidate tracks proportionally by the user's mood weights
 * while keeping order variety when scores are close.
 */
export function biasTracksByMoodWeights(tracks: Track[], tasteProfile: TasteProfileData): Track[] {
  if (tracks.length <= 1 || tasteProfile.totalSignals <= 0) return tracks;
  return tracks
    .map((track, idx) => ({
      track,
      score: scoreTrackByMoodWeights(track, tasteProfile) * 10 - idx * 0.08,
    }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.track);
}

