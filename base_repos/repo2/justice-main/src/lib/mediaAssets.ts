import type { EqPresetId, Track } from '../types/music';

export const EDITORIAL_IMAGES = {
  heroVinyl: '/src/assets/images/hero_studio_vinyl_1798211882630.jpg',
  phonkDrift: '/src/assets/images/discover_phonk_drift_1798510984598.jpg',
  bollywoodRomance: '/src/assets/images/discover_bollywood_romance_1798510984759.jpg',
  lofiNight: '/src/assets/images/discover_lofi_night_1798510985214.jpg',
  gymBeast: '/src/assets/images/discover_gym_beast_1798510985668.jpg',
  desiHiphop: '/src/assets/images/discover_desi_hiphop_1798510984410.jpg',
  partyClub: '/src/assets/images/discover_party_club_1798510985763.jpg',
  lateNight: '/src/assets/images/mood_late_night_1798211882657.jpg',
  acousticWarmth: '/src/assets/images/mood_acoustic_warmth_1798211884035.jpg',
  electronicHorizon: '/src/assets/images/mood_electronic_horizon_1798211884472.jpg',
  classicalDawn: '/src/assets/images/mood_classical_dawn_1798211883407.jpg',
} as const;

export const MOOD_COLLECTIONS = [
  {
    id: 'phonk-drift',
    title: 'Phonk & Drift Bass',
    subtitle: 'Heavy 808s, dark cowbells & night drives',
    accentColor: '#ff2a3b',
    imageUrl: EDITORIAL_IMAGES.phonkDrift,
    searchQuery: 'phonk drift bass dark gym beats',
  },
  {
    id: 'bollywood-romance',
    title: 'Bollywood Romance',
    subtitle: 'Heartfelt Hindi melodies & timeless duets',
    accentColor: '#ff5533',
    imageUrl: EDITORIAL_IMAGES.bollywoodRomance,
    searchQuery: 'bollywood romantic hindi love songs',
  },
  {
    id: 'lofi-night',
    title: 'Late Night Lo-Fi',
    subtitle: 'Rainy window beats, study & chill grooves',
    accentColor: '#ff7b54',
    imageUrl: EDITORIAL_IMAGES.lofiNight,
    searchQuery: 'lofi chill beats study rain',
  },
  {
    id: 'gym-beast',
    title: 'Workout & Beast Mode',
    subtitle: 'High-octane trap & adrenaline drops',
    accentColor: '#ff2a3b',
    imageUrl: EDITORIAL_IMAGES.gymBeast,
    searchQuery: 'gym workout hype trap bass',
  },
  {
    id: 'desi-hiphop',
    title: 'Desi Hip-Hop & Rap',
    subtitle: 'Hard verses, Punjabi bass & street flows',
    accentColor: '#ff5533',
    imageUrl: EDITORIAL_IMAGES.desiHiphop,
    searchQuery: 'indian hip hop punjabi rap',
  },
  {
    id: 'party-club',
    title: 'Party & Club Anthems',
    subtitle: 'High-energy remixes & weekend floor fillers',
    accentColor: '#ff2a3b',
    imageUrl: EDITORIAL_IMAGES.partyClub,
    searchQuery: 'dance party remix edm bollywood',
  },
  {
    id: 'slowed-reverb',
    title: 'Slowed & Reverb',
    subtitle: 'Echoing midnight edits & deep mood vocals',
    accentColor: '#c97b4a',
    imageUrl: EDITORIAL_IMAGES.lateNight,
    searchQuery: 'slowed reverb sad hindi lofi',
  },
  {
    id: 'retro-classics',
    title: '90s Retro Classics',
    subtitle: 'Golden era evergreen hits & nostalgia',
    accentColor: '#e85d3f',
    imageUrl: EDITORIAL_IMAGES.heroVinyl,
    searchQuery: '90s retro bollywood evergreen hits',
  },
] as const;

/**
 * Built-in Web Audio synthesizer soundscapes strictly for verifying
 * the local AudioEngine controls (play/pause, seek, queue, EQ, volume,
 * speed, visualizer, sleep timer) before Phase 3 connects a real
 * licensed music streaming provider.
 */
export const AUDIO_ENGINE_DEMO_TRACKS: Track[] = [
  {
    id: 'synth-demo-amber-rain',
    providerId: 'local_audio_engine',
    providerTrackId: 'demo-amber-rain',
    title: 'Amber Rain Chord Pad',
    artist: 'Audio Engine Test Signal',
    album: 'Local Web Audio Calibration',
    artworkUrl: EDITORIAL_IMAGES.lateNight,
    durationSec: 120,
    genre: 'Test Tone',
    mood: 'Calm',
    availability: 'local_synth_demo',
    licenseInfo: 'Synthesized locally in browser via Web Audio API',
    attribution: 'Built-in engine demo (not a catalogue track)',
    accentColor: '#c97b4a',
    isDemoSynth: true,
    synthFrequency: 174.61, // F3 warm harmonic
  },
  {
    id: 'synth-demo-cedar-pulse',
    providerId: 'local_audio_engine',
    providerTrackId: 'demo-cedar-pulse',
    title: 'Cedar Warmth Harmonic',
    artist: 'Audio Engine Test Signal',
    album: 'Local Web Audio Calibration',
    artworkUrl: EDITORIAL_IMAGES.acousticWarmth,
    durationSec: 120,
    genre: 'Test Tone',
    mood: 'Warm',
    availability: 'local_synth_demo',
    licenseInfo: 'Synthesized locally in browser via Web Audio API',
    attribution: 'Built-in engine demo (not a catalogue track)',
    accentColor: '#b56e35',
    isDemoSynth: true,
    synthFrequency: 196.0, // G3
  },
  {
    id: 'synth-demo-obsidian-sweep',
    providerId: 'local_audio_engine',
    providerTrackId: 'demo-obsidian-sweep',
    title: 'Obsidian Horizon Drone',
    artist: 'Audio Engine Test Signal',
    album: 'Local Web Audio Calibration',
    artworkUrl: EDITORIAL_IMAGES.electronicHorizon,
    durationSec: 120,
    genre: 'Test Tone',
    mood: 'Atmospheric',
    availability: 'local_synth_demo',
    licenseInfo: 'Synthesized locally in browser via Web Audio API',
    attribution: 'Built-in engine demo (not a catalogue track)',
    accentColor: '#e85d3f',
    isDemoSynth: true,
    synthFrequency: 146.83, // D3
  },
  {
    id: 'synth-demo-ivory-drift',
    providerId: 'local_audio_engine',
    providerTrackId: 'demo-ivory-drift',
    title: 'Ivory Dawn Resonance',
    artist: 'Audio Engine Test Signal',
    album: 'Local Web Audio Calibration',
    artworkUrl: EDITORIAL_IMAGES.classicalDawn,
    durationSec: 120,
    genre: 'Test Tone',
    mood: 'Focused',
    availability: 'local_synth_demo',
    licenseInfo: 'Synthesized locally in browser via Web Audio API',
    attribution: 'Built-in engine demo (not a catalogue track)',
    accentColor: '#7e8694',
    isDemoSynth: true,
    synthFrequency: 220.0, // A3
  },
];

export const EQ_PRESETS: Record<EqPresetId, { label: string; bassDb: number; midDb: number; trebleDb: number }> = {
  flat: { label: 'Flat', bassDb: 0, midDb: 0, trebleDb: 0 },
  warm: { label: 'Warm', bassDb: 4, midDb: 1, trebleDb: -2 },
  bass_boost: { label: 'Bass Boost', bassDb: 7, midDb: -1, trebleDb: 0 },
  vocal: { label: 'Vocal', bassDb: -2, midDb: 5, trebleDb: 2 },
  late_night: { label: 'Late Night', bassDb: -3, midDb: 0, trebleDb: -4 },
  bright: { label: 'Bright', bassDb: 0, midDb: 2, trebleDb: 6 },
};
