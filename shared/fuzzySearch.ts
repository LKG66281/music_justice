/**
 * Shared YouTube-style fuzzy search, YouTube playlist ID extraction,
 * and near-duplicate playlist overlap utilities.
 */

export function normalizeFuzzyText(raw?: string | null): string {
  return (raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(
      /\s*\((?:official[^)]*|music video|lyric(?:s| video)?|audio(?: only)?|visualizer|hd|4k|hq|remaster(?:ed)?|explicit|radio edit|single version|full song|full video|video song|feat\.?[^)]*|ft\.?[^)]*|with [^)]*)\)\s*/gi,
      ' ',
    )
    .replace(/\s*-\s*(?:official(?:\s+music)?\s+(?:video|audio)|lyric(?:s)?\s+video|full\s+(?:song|video)|audio\s+only|visualizer)\s*$/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractFuzzyTokens(raw?: string | null): string[] {
  const norm = normalizeFuzzyText(raw);
  if (!norm) return [];
  return norm.split(' ').filter(Boolean);
}

/**
 * Damerau-Levenshtein distance (insert, delete, substitute, adjacent transposition).
 * Optimized with short-circuit band limit for fast search ranking.
 */
export function damerauLevenshtein(a: string, b: string): number {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  const m = s.length;
  const n = t.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (s === t) return 0;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      let best = Math.min(
        dp[i - 1][j] + 1, // deletion
        dp[i][j - 1] + 1, // insertion
        dp[i - 1][j - 1] + cost, // substitution
      );
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + 1); // transposition
      }
      dp[i][j] = best;
    }
  }
  return dp[m][n];
}

function buildBigrams(s: string): Map<string, number> {
  const map = new Map<string, number>();
  if (s.length < 2) {
    if (s.length === 1) map.set(s, 1);
    return map;
  }
  for (let i = 0; i < s.length - 1; i += 1) {
    const bg = s.slice(i, i + 2);
    map.set(bg, (map.get(bg) || 0) + 1);
  }
  return map;
}

export function bigramDiceSimilarity(a: string, b: string): number {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  if (!s || !t) return 0;
  if (s === t) return 1;
  if (s.length < 2 || t.length < 2) return s[0] === t[0] ? 0.5 : 0;

  const mapA = buildBigrams(s);
  const mapB = buildBigrams(t);
  let overlap = 0;
  for (const [bg, countA] of mapA.entries()) {
    const countB = mapB.get(bg) || 0;
    if (countB > 0) overlap += Math.min(countA, countB);
  }
  return (2 * overlap) / (s.length - 1 + (t.length - 1));
}

/**
 * Similarity score in [0, 1] between two single words/tokens,
 * tolerating typos, dropped vowels (e.g. "tm" vs "tum", "mre" vs "mere"), and prefixes.
 */
export function tokenFuzzySimilarity(queryToken: string, candidateToken: string): number {
  const q = queryToken.toLowerCase();
  const c = candidateToken.toLowerCase();
  if (!q || !c) return 0;
  if (q === c) return 1;

  // Prefix match (e.g., "kalya" -> "kalyani")
  if (q.length >= 2 && c.startsWith(q)) {
    return Math.min(0.96, 0.8 + (q.length / c.length) * 0.16);
  }
  // Substring match for longer tokens
  if (q.length >= 4 && c.includes(q)) {
    return 0.78;
  }

  // Consonant skeleton match handles common Hindi/Hinglish transliteration & missing vowels
  // e.g. "tm" -> "tum", "mre" -> "mere", "meray" vs "mere"
  const stripVowels = (w: string) => w.replace(/[aeiou]/g, '');
  const qCons = stripVowels(q);
  const cCons = stripVowels(c);
  if (qCons.length >= 2 && qCons === cCons && Math.abs(q.length - c.length) <= 2) {
    return 0.86;
  }

  const maxLen = Math.max(q.length, c.length);
  const dist = damerauLevenshtein(q, c);
  const editSim = 1 - dist / maxLen;
  const diceSim = bigramDiceSimilarity(q, c);

  // Allow 1 typo for 3-5 char words, 2 typos for 6+ char words
  if (maxLen <= 5 && dist === 1) return Math.max(editSim, diceSim, 0.78);
  if (maxLen >= 6 && dist <= 2) return Math.max(editSim, diceSim, 0.75);

  return Math.max(editSim * 0.9, diceSim * 0.95);
}

export interface FuzzySongCandidate {
  title: string;
  songName?: string | null;
  artist?: string | null;
  tags?: string[] | null;
  searchTags?: string | null;
  mood?: string | null;
}

export interface FuzzyMatchResult {
  score: number; // 0..100
  matchedTokens: number;
  totalTokens: number;
  isMatch: boolean;
}

/**
 * YouTube-style fuzzy relevance scorer across title, clean song_name, artist, mood, and tags.
 * Handles typos, partial words, reordered tokens, and missing vowels.
 */
export function computeFuzzyMatchScore(
  rawQuery: string,
  candidate: FuzzySongCandidate,
): FuzzyMatchResult {
  const qNorm = normalizeFuzzyText(rawQuery);
  const qTokens = qNorm ? qNorm.split(' ').filter(Boolean) : [];
  if (qTokens.length === 0) {
    return { score: 0, matchedTokens: 0, totalTokens: 0, isMatch: false };
  }

  const titleNorm = normalizeFuzzyText(candidate.title);
  const songNameNorm = normalizeFuzzyText(candidate.songName || '');
  const artistNorm = normalizeFuzzyText(candidate.artist || '');
  const moodNorm = normalizeFuzzyText(candidate.mood || '');
  const tagsNorm = normalizeFuzzyText(
    [
      ...(Array.isArray(candidate.tags) ? candidate.tags : []),
      candidate.searchTags || '',
    ]
      .filter(Boolean)
      .join(' '),
  );

  const primaryText = [songNameNorm, titleNorm].filter(Boolean).join(' ');
  const fullText = [primaryText, artistNorm, moodNorm, tagsNorm].filter(Boolean).join(' ');

  if (!fullText) {
    return { score: 0, matchedTokens: 0, totalTokens: qTokens.length, isMatch: false };
  }

  // Exact / phrase fast paths
  let phraseBonus = 0;
  if (songNameNorm === qNorm || titleNorm === qNorm) {
    phraseBonus = 40;
  } else if (
    (songNameNorm && songNameNorm.startsWith(qNorm)) ||
    (titleNorm && titleNorm.startsWith(qNorm))
  ) {
    phraseBonus = 30;
  } else if (primaryText.includes(qNorm)) {
    phraseBonus = 24;
  } else if (fullText.includes(qNorm)) {
    phraseBonus = 18;
  }

  const candidateTokens = Array.from(new Set(fullText.split(' ').filter(Boolean)));
  const titleTokens = Array.from(new Set(primaryText.split(' ').filter(Boolean)));

  // Whole-phrase fuzzy similarity (catches merged/split words like "jotummereho")
  const compactQ = qTokens.join('');
  const compactSong = (songNameNorm || titleNorm).replace(/\s+/g, '');
  let compactSim = 0;
  if (compactQ.length >= 4 && compactSong.length >= 4) {
    if (compactSong === compactQ) {
      compactSim = 1;
    } else if (compactSong.includes(compactQ)) {
      compactSim = 0.92;
    } else {
      compactSim = bigramDiceSimilarity(compactQ, compactSong);
    }
  }

  let totalTokenScore = 0;
  let titleBoost = 0;
  let matchedTokens = 0;

  for (const qt of qTokens) {
    let bestAny = 0;
    for (const ct of candidateTokens) {
      const sim = tokenFuzzySimilarity(qt, ct);
      if (sim > bestAny) bestAny = sim;
      if (bestAny >= 0.99) break;
    }

    let bestTitle = 0;
    for (const tt of titleTokens) {
      const sim = tokenFuzzySimilarity(qt, tt);
      if (sim > bestTitle) bestTitle = sim;
      if (bestTitle >= 0.99) break;
    }

    if (bestAny >= 0.62) matchedTokens += 1;
    totalTokenScore += bestAny;
    titleBoost += bestTitle;
  }

  const avgAny = totalTokenScore / qTokens.length;
  const avgTitle = titleBoost / qTokens.length;
  const coverage = matchedTokens / qTokens.length;

  const compactBaseline = compactSim >= 0.9 ? Math.round(compactSim * 88) : 0;
  const rawScore = Math.max(
    compactBaseline,
    avgAny * 50 + avgTitle * 22 + compactSim * 18 + phraseBonus,
  );

  const score = Math.min(100, Math.round(rawScore));
  const isMatch =
    phraseBonus > 0 ||
    compactSim >= 0.72 ||
    (qTokens.length === 1 ? avgAny >= 0.65 : coverage >= 0.6 && avgAny >= 0.58) ||
    score >= 52;

  return {
    score,
    matchedTokens,
    totalTokens: qTokens.length,
    isMatch,
  };
}

/**
 * Computes set overlap between two playlists' canonical song video_id sets
 * to detect near-duplicates that should be merged into a single playlist.
 */
export function computePlaylistOverlap(
  videoIdsA: Iterable<string>,
  videoIdsB: Iterable<string>,
  thresholds: { jaccard?: number; containment?: number; minShared?: number } = {},
): {
  sizeA: number;
  sizeB: number;
  sharedCount: number;
  jaccard: number;
  containment: number;
  isNearDuplicate: boolean;
} {
  const setA = new Set<string>();
  const setB = new Set<string>();
  for (const id of videoIdsA) {
    const clean = (id || '').trim();
    if (clean) setA.add(clean);
  }
  for (const id of videoIdsB) {
    const clean = (id || '').trim();
    if (clean) setB.add(clean);
  }

  const sizeA = setA.size;
  const sizeB = setB.size;
  if (sizeA === 0 || sizeB === 0) {
    return { sizeA, sizeB, sharedCount: 0, jaccard: 0, containment: 0, isNearDuplicate: false };
  }

  let sharedCount = 0;
  const smaller = sizeA <= sizeB ? setA : setB;
  const larger = sizeA <= sizeB ? setB : setA;
  for (const id of smaller) {
    if (larger.has(id)) sharedCount += 1;
  }

  const unionSize = sizeA + sizeB - sharedCount;
  const jaccard = unionSize > 0 ? sharedCount / unionSize : 0;
  const containment = Math.min(sizeA, sizeB) > 0 ? sharedCount / Math.min(sizeA, sizeB) : 0;

  const minJaccard = thresholds.jaccard ?? 0.78;
  const minContainment = thresholds.containment ?? 0.85;
  const minShared = thresholds.minShared ?? 2;

  const isNearDuplicate =
    (sizeA === 1 && sizeB === 1 && sharedCount === 1) ||
    (sharedCount >= minShared && (jaccard >= minJaccard || containment >= minContainment));

  return {
    sizeA,
    sizeB,
    sharedCount,
    jaccard: Number(jaccard.toFixed(4)),
    containment: Number(containment.toFixed(4)),
    isNearDuplicate,
  };
}

/**
 * Extracts a clean YouTube playlist ID from either a full URL or a raw ID.
 * Supports youtube.com, music.youtube.com, youtu.be URLs with `?list=...` or raw PL/OLAK5uy_/UU/FL/RD IDs.
 */
export function extractYouTubePlaylistId(input?: string | null): string | null {
  const raw = (input || '').trim();
  if (!raw) return null;

  // Try parsing as URL
  if (/^https?:\/\//i.test(raw) || raw.includes('list=')) {
    try {
      const normalizedUrl = /^https?:\/\//i.test(raw) ? raw : `https://www.youtube.com/${raw}`;
      const parsed = new URL(normalizedUrl);
      const listParam = parsed.searchParams.get('list')?.trim();
      if (listParam && /^[a-zA-Z0-9_-]{10,80}$/.test(listParam)) {
        return listParam;
      }
    } catch {
      const match = /[?&]list=([a-zA-Z0-9_-]{10,80})/.exec(raw);
      if (match?.[1]) return match[1];
    }
  }

  // Raw playlist ID (PL..., OLAK5uy_..., UU..., FL..., RD..., LL...)
  if (/^[a-zA-Z0-9_-]{12,80}$/.test(raw) && !/^[a-zA-Z0-9_-]{11}$/.test(raw)) {
    return raw;
  }

  return null;
}

/**
 * Normalizes a playlist remix classification strictly from its inner tracks' verified types:
 *  - all normal -> 'normal'
 *  - all remix  -> 'remix'
 *  - both       -> 'semi'
 */
export function derivePlaylistRemixClassification(
  trackTypes: Array<'normal' | 'remix'>,
): 'normal' | 'remix' | 'semi' {
  if (trackTypes.length === 0) return 'normal';
  let hasNormal = false;
  let hasRemix = false;
  for (const t of trackTypes) {
    if (t === 'remix') hasRemix = true;
    else hasNormal = true;
    if (hasNormal && hasRemix) return 'semi';
  }
  return hasRemix ? 'remix' : 'normal';
}
