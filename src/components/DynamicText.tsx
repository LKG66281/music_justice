import { useMemo, type CSSProperties } from 'react';
import { usePlayer } from '../context/PlayerContext';
import {
  buildCharOffsets,
  pickRandomTextAnimation,
  shouldAnimatePerCharacter,
  type DynamicTextAnimation,
} from '../lib/dynamicText';

interface DynamicTextProps {
  text: string;
  className?: string;
  animKey?: string | number;
  forceMode?: DynamicTextAnimation;
}

export function DynamicText({ text, className = '', animKey, forceMode }: DynamicTextProps) {
  const { dynamicMode } = usePlayer();

  const chosen = useMemo(() => {
    const mode = forceMode ?? pickRandomTextAnimation();
    const seed = Math.random() * 1000;
    const perChar = shouldAnimatePerCharacter(text, mode);
    const offsets = perChar ? buildCharOffsets(text.length, mode, seed) : [];
    return { mode, perChar, offsets };
    // Re-roll entrance animation when text or animKey changes, or when toggling into dynamic mode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, animKey, dynamicMode, forceMode]);

  if (!dynamicMode || !text) {
    return <span className={className}>{text}</span>;
  }

  if (chosen.perChar) {
    const chars = Array.from(text);
    const charClass =
      chosen.mode === 'rain'
        ? 'dt-char-rain'
        : chosen.mode === 'scatter'
          ? 'dt-char-scatter'
          : 'dt-char-drop';

    return (
      <span
        className={className}
        aria-label={text}
        data-dynamic-anim={chosen.mode}
      >
        {chars.map((ch, idx) => {
          if (ch === ' ') {
            return <span key={idx}> </span>;
          }
          const offset = chosen.offsets[idx] ?? { dx: 0, dy: -28, rot: 0, delayMs: idx * 18 };
          const style = {
            '--dt-dx': `${offset.dx}px`,
            '--dt-dy': `${offset.dy}px`,
            '--dt-rot': `${offset.rot}deg`,
            animationDelay: `${offset.delayMs}ms`,
          } as CSSProperties;
          return (
            <span
              key={idx}
              aria-hidden="true"
              className={`dt-char ${charClass}`}
              style={style}
            >
              {ch}
            </span>
          );
        })}
      </span>
    );
  }

  const blockClass = chosen.mode === 'iris' ? 'dt-block-iris' : 'dt-block-rise';
  return (
    <span className={className} data-dynamic-anim={chosen.mode}>
      <span className={blockClass}>{text}</span>
    </span>
  );
}
