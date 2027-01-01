import type { VoiceMode } from '../hooks/useWakeWordVoice';
import type { Track } from '../types/music';

export type RobotMood = 'happy' | 'chill' | 'intense' | 'sad' | 'focused' | 'neutral';

export const MOOD_LABELS: Record<RobotMood, string> = {
  happy: 'Upbeat',
  chill: 'Chill',
  intense: 'Intense',
  sad: 'Ambient',
  focused: 'Focused',
  neutral: 'Discovery',
};

const INTENSE_RE = /\b(phonk|metal|rock|hardstyle|drift|bass|rage|trap|dubstep|workout|gym|hype|beast|dark|heavy|electronic|edm|rave|drill|punk|aggressive|brazilian funk)\b/i;
const CHILL_RE = /\b(lofi|lo-fi|chill|study|relax|cafe|coffee|jazz|soul|smooth|bossa|soft|night|midnight|late night|sleep|mellow|acoustic|calm)\b/i;
const SAD_RE = /\b(sad|ambient|rain|melancholy|heartbreak|slow|slowed|reverb|piano|lonely|empty|nostalgia|cry|ballad|grief|blue|emotional|somber)\b/i;
const HAPPY_RE = /\b(happy|upbeat|pop|party|dance|disco|groove|funk|summer|sunny|good vibes|feel good|indie pop|bollywood dance|punjabi|afrobeats|vibe)\b/i;

export function inferRobotMood(options: {
  currentTrack: Track | null;
  voiceMode?: VoiceMode;
  topCategories?: string[];
  isPlaying?: boolean;
}): RobotMood {
  const { currentTrack, voiceMode, topCategories = [] } = options;

  if (voiceMode === 'thinking' || voiceMode === 'searching') {
    return 'focused';
  }

  if (currentTrack) {
    const haystack = [
      currentTrack.title,
      currentTrack.artist,
      currentTrack.album ?? '',
      currentTrack.genre ?? '',
      currentTrack.mood ?? '',
    ].join(' ');

    if (INTENSE_RE.test(haystack)) return 'intense';
    if (SAD_RE.test(haystack)) return 'sad';
    if (CHILL_RE.test(haystack)) return 'chill';
    if (HAPPY_RE.test(haystack)) return 'happy';
  }

  const tasteHaystack = topCategories.join(' ');
  if (tasteHaystack) {
    if (INTENSE_RE.test(tasteHaystack)) return 'intense';
    if (SAD_RE.test(tasteHaystack)) return 'sad';
    if (CHILL_RE.test(tasteHaystack)) return 'chill';
    if (HAPPY_RE.test(tasteHaystack)) return 'happy';
  }

  return 'neutral';
}

const PROMPT_POOLS: Record<RobotMood, string[]> = {
  neutral: [
    'Play something trending right now',
    'Call the girl robot and have a coffee break',
    'Turn into a crimson bird',
    'Go fight the dinosaur!',
    'Play my saved playlist',
    'Open Live Rooms to see who is spinning',
    'Search for indie electronic gems',
    'Clear the playback queue',
  ],
  happy: [
    'Queue high-energy feel-good pop',
    'Play a party dance mix right now',
    'Call the girl robot and dance together!',
    'Do a 5-step dance break!',
    'Make a playlist for good vibes',
    'Shuffle songs matching this energy',
    'Share this track with my chat group',
    'Find infectious groove anthems',
  ],
  chill: [
    'Play late-night lo-fi beats',
    'Sit at the coffee table and drink coffee',
    'Turn into a bird and chill on screen',
    'Build a deep focus study playlist',
    'Find mellow acoustic tracks for tonight',
    'Queue smooth jazz & soul vibes',
    'Recommend midnight drive chill songs',
    'Add warm cafe beats to the queue',
  ],
  intense: [
    'Drop heavy drift phonk tracks',
    'Go fight the giant katana robot boss!',
    'Go fight the T-Rex dinosaur!',
    'Play a high-octane gym playlist',
    'Queue hard-hitting bass & dark trap',
    'Turn up the intensity — next track',
    'Build a Night Runner phonk mix',
    'Play peak adrenaline rave beats',
  ],
  sad: [
    'Play slow ambient rain instrumentals',
    'Turn into the crimson bird for a while',
    'Have a quiet coffee break together',
    'Find gentle slowed + reverb tracks',
    'Build a quiet midnight reflection playlist',
    'Queue soft piano & emotional ballads',
    'Play atmospheric melancholic songs',
    'Discover understated indie ballads',
  ],
  focused: [
    'Play minimal instrumental focus beats',
    'Build a 2-hour coding flow playlist',
    'Find steady ambient synthwave',
    'Clear the queue and start fresh',
    'Check what is currently in my queue',
    'Search for deep concentration lo-fi',
    'Skip to the next song',
    'Open my library playlists',
  ],
};

export function getMoodPrompts(mood: RobotMood, count = 4, offset = 0): string[] {
  const pool = PROMPT_POOLS[mood] ?? PROMPT_POOLS.neutral;
  const safeCount = Math.max(1, Math.min(pool.length, count));
  const start = ((offset % pool.length) + pool.length) % pool.length;
  const out: string[] = [];
  for (let i = 0; i < safeCount; i++) {
    out.push(pool[(start + i) % pool.length]);
  }
  return out;
}

export function getMoodPoolSize(mood: RobotMood): number {
  return (PROMPT_POOLS[mood] ?? PROMPT_POOLS.neutral).length;
}
