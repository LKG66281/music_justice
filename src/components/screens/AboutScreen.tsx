import { Cpu, Database, Disc3, Layers, ShieldCheck, Sparkles, Zap } from 'lucide-react';

const MUSIC_SOURCES = [
  { name: 'Audius', detail: 'Independent music streams, charts, and community playlists.' },
  { name: 'Jamendo', detail: 'Licensed independent tracks and full-length albums.' },
  { name: 'YouTube Music', detail: 'Played cleanly via the official embedded YouTube player.' },
  { name: 'Internet Archive', detail: 'Public-domain recordings, jazz, classical, and folk archives.' },
  { name: 'Live Radio', detail: 'Free global HTTPS live radio stations across genres.' },
];

const DATABASE_ARCHITECTURE = [
  {
    title: 'Canonical Songs Catalog (Supabase PostgreSQL)',
    detail:
      'Every YouTube track is stored once in public.songs keyed strictly by its unique 11-character video_id. Duplicate rows are never created—if a song is imported or tagged again, its lowercase mood, artist, remix, and version tags (slowed, sped up, lofi) merge automatically onto the single canonical record.',
  },
  {
    title: 'Relational Playlists & Personal Aliases',
    detail:
      'Shared playlists live in public.playlists using a real YouTube playlist ID while a many-to-many playlist_items junction table links songs in exact order without duplicating track data. Your own custom playlist names are saved privately in user_playlists so the shared catalog never loses its canonical title.',
  },
  {
    title: 'Zero-Token Cache-First Lookup',
    detail:
      'When anyone searches for a song or opens an imported playlist, Justice queries Supabase first. Matching songs and playlists load directly from the database without burning YouTube API quota; external fetches and AI tagging only run for brand-new video_ids.',
  },
  {
    title: 'Personal Library, Rooms & Browser Cache',
    detail:
      'Guests keep favourites, local playlists, and listening preferences in browser localStorage. Signing in with Google syncs your profile, private chat groups, custom playlist labels, and real-time listening rooms through Firebase Firestore.',
  },
];

export function AboutScreen() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-bold tracking-tight text-[#E6E6EE]">About Justice</h1>
        <p className="mt-1 max-w-2xl text-sm text-[#A1A1B5]">
          Fast, private music discovery, synchronized listening rooms, smart database caching, and automatic voice control.
        </p>
      </div>

      {/* Database & Storage Architecture */}
      <section className="hud-panel hud-reticles space-y-4 p-5 sm:p-6">
        <div className="flex items-center gap-2">
          <Database className="h-4.5 w-4.5 text-[#FF2A3B]" aria-hidden="true" />
          <h2 className="font-display text-base font-semibold text-[#E6E6EE]">
            Database & How Everything Is Stored
          </h2>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          {DATABASE_ARCHITECTURE.map((item) => (
            <div
              key={item.title}
              className="hud-panel-sm border-[#2C2C36] bg-[#0F0F12]/80 p-4"
            >
              <h3 className="font-display text-xs font-semibold tracking-wide text-[#FF7B54]">
                {item.title}
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#A1A1B5]">{item.detail}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Music Sources */}
      <section className="hud-panel space-y-3 p-5 sm:p-6">
        <div className="flex items-center gap-2">
          <Disc3 className="h-4.5 w-4.5 text-[#FF2A3B]" aria-hidden="true" />
          <h2 className="font-display text-base font-semibold text-[#E6E6EE]">Music Sources</h2>
        </div>
        <div className="divide-y divide-[#2C2C36] border-t border-[#2C2C36]">
          {MUSIC_SOURCES.map((src) => (
            <div key={src.name} className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-baseline sm:gap-2">
              <span className="font-display text-xs font-semibold text-[#E6E6EE] sm:min-w-[165px]">
                {src.name}
              </span>
              <span className="text-xs text-[#A1A1B5]">{src.detail}</span>
            </div>
          ))}
        </div>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="hud-panel p-5 sm:p-6">
          <div className="flex items-center gap-2">
            <Cpu className="h-4.5 w-4.5 text-[#FF2A3B]" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-[#E6E6EE]">
              Companion Modes: Normal vs Dynamic
            </h2>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-[#A1A1B5]">
            Switch anytime from the header toggle. <strong className="text-[#E6E6EE]">Normal Mode</strong> is tuned for low-end devices and battery saving with a clean resting companion. <strong className="text-[#E6E6EE]">Dynamic Mode</strong> is built for devices with higher RAM, unlocking T-Rex fireball battles, Crow ambushes, Giant Mech katana &amp; portal duels, bird transformations, and free-roam flight.
          </p>
        </section>

        <section className="hud-panel p-5 sm:p-6">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4.5 w-4.5 text-[#FF5533]" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-[#E6E6EE]">
              Justice Voice &amp; AI Assistant
            </h2>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-[#A1A1B5]">
            Search and play songs, import YouTube playlists into the shared catalog, manage queues, or message chat groups by text or voice using custom wake words in Profile—even while the companion is battling on screen.
          </p>
        </section>
      </div>

      <section className="hud-panel p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4.5 w-4.5 text-[#FF2A3B]" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-[#E6E6EE]">Privacy by Default</h2>
          </div>
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-[#7E7E90]">
            <Layers className="h-3 w-3 text-[#FF5533]" aria-hidden="true" />
            <Zap className="h-3 w-3 text-[#FF2A3B]" aria-hidden="true" />
            Member-Only Groups
          </span>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-[#A1A1B5]">
          Activity sharing and public profiles start turned off. Chat groups are strictly member-only, and you can export or delete your account and cloud data anytime from Profile.
        </p>
      </section>
    </div>
  );
}
