export type TasteCategoryKey =
  | 'romantic'
  | 'phonk'
  | 'funk'
  | 'sad'
  | 'hip_hop'
  | 'rap'
  | 'pop'
  | 'rock'
  | 'lofi'
  | 'english'
  | 'hindi'
  | 'movie'
  | 'bhakti'
  | 'ambient'
  | 'workout'
  | 'live_radio';

export type TasteScores = Record<TasteCategoryKey, number>;

export interface TasteProfileData {
  scores: TasteScores;
  totalSignals: number;
  updatedAt: string;
}

export interface TasteCategoryMeta {
  key: TasteCategoryKey;
  label: string;
  searchQuery: string;
  keywords: string[];
}

export const TASTE_CATEGORIES: TasteCategoryMeta[] = [
  {
    key: 'romantic',
    label: 'Romantic',
    searchQuery: 'romantic songs',
    keywords: ['romantic', 'love', 'heart', 'valentine', 'ballad', 'intimate', 'pyar', 'ishq', 'mohabbat', 'dil', 'ishq wala'],
  },
  {
    key: 'phonk',
    label: 'Phonk',
    searchQuery: 'phonk',
    keywords: ['phonk', 'drift phonk', 'brazilian phonk', 'memphis', 'cowbell', 'kordhell', 'dvrst', 'interworld', 'aggressive bass'],
  },
  {
    key: 'funk',
    label: 'Funk & Groove',
    searchQuery: 'funk groove soul',
    keywords: ['funk', 'funky', 'groove', 'boogie', 'disco', 'electro funk', 'synth funk', 'neo-soul', 'soul', 'nu disco', 'jazz'],
  },
  {
    key: 'sad',
    label: 'Sad',
    searchQuery: 'sad songs',
    keywords: ['sad', 'heartbreak', 'broken', 'lonely', 'cry', 'tears', 'emotional', 'melancholy', 'dard', 'judai', 'bewafa', 'hurt'],
  },
  {
    key: 'hip_hop',
    label: 'Hip-Hop',
    searchQuery: 'hip hop beats',
    keywords: ['hip-hop', 'hip hop', 'hiphop', 'boom bap', 'trap', 'r&b', 'rnb', 'urban', 'old school hip hop'],
  },
  {
    key: 'rap',
    label: 'Rap',
    searchQuery: 'rap songs',
    keywords: ['rap', 'rapper', 'drill', 'freestyle', 'cypher', 'bars', 'desi hip hop', 'eminem', 'kendrick', 'drake', 'raftaar', 'kr$na'],
  },
  {
    key: 'pop',
    label: 'Pop',
    searchQuery: 'pop hits',
    keywords: ['pop', 'dance pop', 'synthpop', 'synth-pop', 'chart', 'mainstream', 'k-pop', 'kpop', 'electropop', 'indie pop'],
  },
  {
    key: 'rock',
    label: 'Rock & Alt',
    searchQuery: 'rock alternative',
    keywords: ['rock', 'alt', 'alternative', 'indie rock', 'punk', 'metal', 'grunge', 'garage', 'post-rock', 'classic rock', 'hard rock'],
  },
  {
    key: 'lofi',
    label: 'Lo-Fi & Chill',
    searchQuery: 'lofi chill beats',
    keywords: ['lo-fi', 'lofi', 'chill', 'chillhop', 'study', 'rainy', 'sleep', 'vibe', 'mellow', 'downtempo', 'acoustic', 'unplugged'],
  },
  {
    key: 'english',
    label: 'English',
    searchQuery: 'english songs',
    keywords: ['english', 'western', 'hollywood', 'billboard', 'english songs', 'english pop', 'weeknd', 'taylor swift', 'ed sheeran', 'billie eilish', 'dua lipa'],
  },
  {
    key: 'hindi',
    label: 'Hindi & Bollywood',
    searchQuery: 'bollywood hindi songs',
    keywords: ['hindi', 'bollywood', 'punjabi', 'urdu', 'desi', 'ghazal', 'sufi', 'arijit', 'atif', 'rahman', 'indian', 'qawwali', 'bhangra', 'tu hai kahan'],
  },
  {
    key: 'movie',
    label: 'Movie & OST',
    searchQuery: 'movie soundtrack songs',
    keywords: ['movie', 'soundtrack', 'ost', 'film', 'cinema', 'theme song', 'score', 'motion picture', 'anime ost', 'series theme'],
  },
  {
    key: 'bhakti',
    label: 'Bhakti & Devotional',
    searchQuery: 'bhakti devotional songs',
    keywords: ['bhakti', 'bhajan', 'aarti', 'chalisa', 'mantra', 'devotional', 'kirtan', 'stotram', 'shiva', 'krishna', 'ram', 'hanuman'],
  },
  {
    key: 'ambient',
    label: 'Ambient & Mind Music',
    searchQuery: 'ambient mind relaxing music',
    keywords: ['ambient', 'drone', 'meditation', 'nature', 'mind music', 'mind relaxing', 'atmospheric', 'space', 'peaceful', 'piano', 'classical', 'instrumental'],
  },
  {
    key: 'workout',
    label: 'Workout & Gym',
    searchQuery: 'workout gym motivation music',
    keywords: ['workout', 'gym', 'fitness', 'pump', 'motivation', 'cardio', 'training', 'running', 'edm', 'electronic', 'hardstyle', 'energy'],
  },
  {
    key: 'live_radio',
    label: 'Live Radio',
    searchQuery: 'live radio',
    keywords: ['radio', 'live stream', 'broadcast', 'fm', 'station', 'on air'],
  },
];

export const TASTE_STORAGE_KEY = 'sona_taste_profile_v1';

const MAX_SCORE = 500;
const GENTLE_DECAY_FACTOR = 0.97;

export function createEmptyTasteScores(): TasteScores {
  return {
    romantic: 0,
    phonk: 0,
    funk: 0,
    sad: 0,
    hip_hop: 0,
    rap: 0,
    pop: 0,
    rock: 0,
    lofi: 0,
    english: 0,
    hindi: 0,
    movie: 0,
    bhakti: 0,
    ambient: 0,
    workout: 0,
    live_radio: 0,
  };
}

export function createEmptyTasteProfile(): TasteProfileData {
  return {
    scores: createEmptyTasteScores(),
    totalSignals: 0,
    updatedAt: new Date().toISOString(),
  };
}

const LEGACY_KEY_MAP: Record<string, TasteCategoryKey> = {
  lofi_chill: 'lofi',
  indian_bollywood: 'hindi',
  electronic: 'workout',
  jazz_blues: 'funk',
  acoustic: 'lofi',
  classical: 'ambient',
};

export function normalizeTasteProfile(raw: unknown): TasteProfileData {
  const base = createEmptyTasteProfile();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as { scores?: Record<string, unknown>; totalSignals?: unknown; updatedAt?: unknown };
  if (obj.scores && typeof obj.scores === 'object') {
    for (const cat of TASTE_CATEGORIES) {
      const val = obj.scores[cat.key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        base.scores[cat.key] = Math.max(0, Math.min(MAX_SCORE, Number(val.toFixed(1))));
      }
    }
    for (const [legacyKey, targetKey] of Object.entries(LEGACY_KEY_MAP)) {
      const val = obj.scores[legacyKey];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
        base.scores[targetKey] = Math.max(
          0,
          Math.min(MAX_SCORE, Number((base.scores[targetKey] + val).toFixed(1)))
        );
      }
    }
  }
  if (typeof obj.totalSignals === 'number' && Number.isFinite(obj.totalSignals)) {
    base.totalSignals = Math.max(0, Math.min(100000, Math.round(obj.totalSignals)));
  }
  if (typeof obj.updatedAt === 'string') {
    base.updatedAt = obj.updatedAt;
  }
  return base;
}

export function loadLocalTasteProfile(): TasteProfileData {
  try {
    const raw = localStorage.getItem(TASTE_STORAGE_KEY);
    if (!raw) return createEmptyTasteProfile();
    return normalizeTasteProfile(JSON.parse(raw));
  } catch {
    return createEmptyTasteProfile();
  }
}

export function saveLocalTasteProfile(profile: TasteProfileData): void {
  try {
    localStorage.setItem(TASTE_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota errors
  }
}

export function inferTasteCategories(signal: {
  title?: string;
  artist?: string;
  genre?: string;
  mood?: string;
  query?: string;
  playlistTitle?: string;
  providerId?: string;
  isLive?: boolean;
}): TasteCategoryKey[] {
  const matched = new Set<TasteCategoryKey>();

  if (signal.isLive || signal.providerId === 'radio') {
    matched.add('live_radio');
  }

  const haystack = [
    signal.playlistTitle ?? '',
    signal.genre ?? '',
    signal.mood ?? '',
    signal.title ?? '',
    signal.artist ?? '',
    signal.query ?? '',
  ]
    .join(' ')
    .toLowerCase();

  if (!haystack.trim()) {
    return Array.from(matched);
  }

  for (const cat of TASTE_CATEGORIES) {
    if (cat.key === 'live_radio' && matched.has('live_radio')) continue;
    for (const kw of cat.keywords) {
      if (haystack.includes(kw)) {
        matched.add(cat.key);
        break;
      }
    }
  }

  return Array.from(matched).slice(0, 4);
}

const EVENT_DELTAS: Record<string, number> = {
  track_started: 1,
  track_completed: 2,
  track_liked: 3,
  track_replayed: 2.5,
  playlist_added: 2,
  search_performed: 1,
  track_skipped: -1,
  track_disliked: -2,
  playlist_removed: 0,
};

export function applyTasteSignal(
  current: TasteProfileData,
  eventType: string,
  signal: {
    title?: string;
    artist?: string;
    genre?: string;
    mood?: string;
    query?: string;
    playlistTitle?: string;
    providerId?: string;
    isLive?: boolean;
  }
): { next: TasteProfileData; changed: boolean } {
  const delta = EVENT_DELTAS[eventType] ?? 0;
  if (delta === 0) return { next: current, changed: false };

  const categories = inferTasteCategories(signal);
  if (categories.length === 0) return { next: current, changed: false };

  const nextScores: TasteScores = { ...current.scores };
  let changed = false;

  if (delta > 0) {
    for (const cat of TASTE_CATEGORIES) {
      const prev = nextScores[cat.key] ?? 0;
      if (prev > 0) {
        const decayed = prev * GENTLE_DECAY_FACTOR;
        nextScores[cat.key] = decayed < 0.1 ? 0 : Number(decayed.toFixed(1));
        if (nextScores[cat.key] !== prev) {
          changed = true;
        }
      }
    }
  }

  for (const cat of categories) {
    const prev = nextScores[cat] ?? 0;
    const updated = Number(Math.max(0, Math.min(MAX_SCORE, prev + delta)).toFixed(1));
    if (updated !== prev) {
      nextScores[cat] = updated;
      changed = true;
    }
  }

  if (!changed) return { next: current, changed: false };

  return {
    next: {
      scores: nextScores,
      totalSignals: Math.min(100000, current.totalSignals + 1),
      updatedAt: new Date().toISOString(),
    },
    changed: true,
  };
}

export interface RankedMoodWeight {
  key: TasteCategoryKey;
  label: string;
  searchQuery: string;
  score: number;
  weight: number;
  percent: number;
}

export function getMoodWeights(profile: TasteProfileData): {
  totalScore: number;
  weights: Record<TasteCategoryKey, number>;
  ranked: RankedMoodWeight[];
} {
  const weights = createEmptyTasteScores();
  let totalScore = 0;

  for (const cat of TASTE_CATEGORIES) {
    const raw = profile.scores[cat.key] ?? 0;
    if (raw > 0) totalScore += raw;
  }

  const ranked: RankedMoodWeight[] = [];
  if (totalScore > 0) {
    for (const cat of TASTE_CATEGORIES) {
      const score = profile.scores[cat.key] ?? 0;
      const weight = score > 0 ? score / totalScore : 0;
      weights[cat.key] = weight;
      if (score > 0) {
        ranked.push({
          key: cat.key,
          label: cat.label,
          searchQuery: cat.searchQuery,
          score: Number(score.toFixed(1)),
          weight,
          percent: Math.round(weight * 100),
        });
      }
    }
    ranked.sort((a, b) => b.score - a.score);
  }

  return { totalScore, weights, ranked };
}

export function pickProportionalCategories(
  profile: TasteProfileData,
  count = 2
): RankedMoodWeight[] {
  const { ranked } = getMoodWeights(profile);
  if (ranked.length <= count) return ranked;

  const pool = [...ranked];
  const picked: RankedMoodWeight[] = [];

  while (picked.length < count && pool.length > 0) {
    const total = pool.reduce((sum, item) => sum + item.score, 0);
    if (total <= 0) break;
    let r = Math.random() * total;
    let chosenIdx = pool.length - 1;
    for (let i = 0; i < pool.length; i += 1) {
      r -= pool[i].score;
      if (r <= 0) {
        chosenIdx = i;
        break;
      }
    }
    picked.push(pool[chosenIdx]);
    pool.splice(chosenIdx, 1);
  }

  return picked;
}

export function scoreTrackByMoodWeights(
  signal: {
    title?: string;
    artist?: string;
    genre?: string;
    mood?: string;
    providerId?: string;
    isLive?: boolean;
  },
  profile: TasteProfileData
): number {
  const { weights, totalScore } = getMoodWeights(profile);
  if (totalScore <= 0) return 0;

  const matched = inferTasteCategories(signal);
  if (matched.length === 0) return 0;

  let combinedWeight = 0;
  for (const key of matched) {
    combinedWeight += weights[key] ?? 0;
  }
  return Math.min(1, combinedWeight);
}

export function getTopTasteCategories(
  profile: TasteProfileData,
  limit = 4
): Array<{ key: TasteCategoryKey; label: string; score: number }> {
  return TASTE_CATEGORIES.map((cat) => ({
    key: cat.key,
    label: cat.label,
    score: Number((profile.scores[cat.key] ?? 0).toFixed(1)),
  }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

export function formatTasteSummaryForAI(profile: TasteProfileData): string {
  const { ranked } = getMoodWeights(profile);
  if (ranked.length === 0) return '';
  return ranked
    .slice(0, 8)
    .map((item) => `${item.label} ${item.percent}% (${item.score})`)
    .join(', ');
}

export function serializeMoodWeightsForAI(profile: TasteProfileData): Record<string, number> | undefined {
  const { ranked } = getMoodWeights(profile);
  if (ranked.length === 0) return undefined;
  const out: Record<string, number> = {};
  for (const item of ranked.slice(0, 10)) {
    out[item.key] = Number(item.weight.toFixed(3));
  }
  return out;
}
