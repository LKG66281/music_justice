interface JusticeLogoMarkProps {
  className?: string;
}

/**
 * Geometric horned demon-skull & waveform crest.
 * Crisp at 16px favicons up to full display sizes in obsidian, neon crimson, and ember.
 */
export function JusticeLogoMark({ className = 'h-7 w-7' }: JusticeLogoMarkProps) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      {/* Sharp twin demon horns */}
      <path d="M18 26L8 12L13 5L21 15L26 19L21 26H18Z" fill="#FF2A3B" />
      <path d="M13 5L21 15L19 18L11 11L13 5Z" fill="#FF5533" />
      <path d="M46 26L56 12L51 5L43 15L38 19L43 26H46Z" fill="#FF2A3B" />
      <path d="M51 5L43 15L45 18L53 11L51 5Z" fill="#FF5533" />
      {/* Crown ember spike */}
      <path d="M32 13L35.5 20L32 23L28.5 20L32 13Z" fill="#FF5533" />
      {/* Angular skull armor shield */}
      <path
        d="M19 24L26 20H38L45 24L48 35L43 45L38.5 52H25.5L21 45L16 35L19 24Z"
        fill="#16161C"
        stroke="#E6E6EE"
        strokeWidth="2.2"
        strokeLinejoin="miter"
      />
      {/* Inner crimson visor bevel */}
      <path
        d="M21.5 26.5L27 23.5H37L42.5 26.5L45 34.8L41 43L37 49H27L23 43L19 34.8L21.5 26.5Z"
        fill="#0F0F12"
        stroke="#FF2A3B"
        strokeWidth="1.2"
        strokeLinejoin="miter"
      />
      {/* Menacing slanted crimson visor eyes */}
      <path d="M22.5 30.5L30.5 33L28.5 36.2L22 34L22.5 30.5Z" fill="#FF2A3B" />
      <path d="M24 31.6L28.8 33.1L28 34.4L24 33V31.6Z" fill="#FF7B54" />
      <path d="M41.5 30.5L33.5 33L35.5 36.2L42 34L41.5 30.5Z" fill="#FF2A3B" />
      <path d="M40 31.6L35.2 33.1L36 34.4L40 33V31.6Z" fill="#FF7B54" />
      {/* Nose chevron */}
      <path d="M32 36L34.5 39.8H29.5L32 36Z" fill="#FF5533" />
      {/* Waveform jaw bars */}
      <rect x="25.5" y="42.5" width="2" height="3.8" fill="#FF2A3B" />
      <rect x="28.3" y="41.2" width="2" height="6.2" fill="#FF5533" />
      <rect x="31" y="40.4" width="2" height="7.8" fill="#FF7B54" />
      <rect x="33.7" y="41.2" width="2" height="6.2" fill="#FF5533" />
      <rect x="36.5" y="42.5" width="2" height="3.8" fill="#FF2A3B" />
    </svg>
  );
}

interface JusticeLogoProps {
  markClassName?: string;
  wordmarkClassName?: string;
  showWordmark?: boolean;
}

export function JusticeLogo({
  markClassName = 'h-7 w-7 shrink-0',
  wordmarkClassName = 'font-pixel text-base font-normal tracking-[0.14em] text-[#E6E6EE]',
  showWordmark = true,
}: JusticeLogoProps) {
  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap">
      <JusticeLogoMark className={markClassName} />
      {showWordmark && <span className={wordmarkClassName}>JUSTICE</span>}
    </span>
  );
}
