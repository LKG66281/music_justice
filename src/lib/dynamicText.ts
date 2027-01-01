export const DYNAMIC_TEXT_ANIMATIONS = ['rain', 'iris', 'scatter', 'rise', 'drop'] as const;

export type DynamicTextAnimation = (typeof DYNAMIC_TEXT_ANIMATIONS)[number];

export interface DynamicCharOffset {
  dx: number;
  dy: number;
  rot: number;
  delayMs: number;
}

export function pickRandomTextAnimation(randomFn: () => number = Math.random): DynamicTextAnimation {
  const idx = Math.floor(Math.max(0, Math.min(0.999999, randomFn())) * DYNAMIC_TEXT_ANIMATIONS.length);
  return DYNAMIC_TEXT_ANIMATIONS[idx];
}

export function shouldAnimatePerCharacter(text: string, mode: DynamicTextAnimation): boolean {
  if (!text || text.length > 52) return false;
  return mode === 'rain' || mode === 'scatter' || mode === 'drop';
}

/**
 * Deterministic hash-based offset per character index + seed so animations stay varied
 * across different text items while remaining pure and testable.
 */
export function buildCharOffsets(
  length: number,
  mode: DynamicTextAnimation,
  seed = 1,
): DynamicCharOffset[] {
  const safeLen = Math.max(0, Math.min(length, 52));
  const out: DynamicCharOffset[] = [];
  for (let i = 0; i < safeLen; i++) {
    const h = Math.abs(Math.sin((i + 1) * 12.9898 + seed * 78.233) * 43758.5453) % 1;
    const h2 = Math.abs(Math.sin((i + 1) * 39.3468 + seed * 11.135) * 24634.6345) % 1;
    const staggerBase = mode === 'rain' ? 22 : mode === 'drop' ? 18 : 16;
    const jitter = Math.round(h * 110);
    const delayMs = Math.min(340, i * staggerBase + jitter);

    if (mode === 'rain') {
      out.push({
        dx: Math.round((h2 - 0.5) * 14),
        dy: -Math.round(28 + h * 34),
        rot: Math.round((h - 0.5) * 16),
        delayMs,
      });
    } else if (mode === 'scatter') {
      const signX = i % 2 === 0 ? -1 : 1;
      const signY = h2 > 0.5 ? -1 : 1;
      out.push({
        dx: signX * Math.round(14 + h * 26),
        dy: signY * Math.round(12 + h2 * 22),
        rot: Math.round((h - 0.5) * 22),
        delayMs,
      });
    } else {
      // drop
      out.push({
        dx: 0,
        dy: -Math.round(18 + h * 22),
        rot: Math.round((h2 - 0.5) * 12),
        delayMs,
      });
    }
  }
  return out;
}
