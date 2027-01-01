import { useEffect, useRef } from 'react';
import {
  getActiveAccentHex,
  hasCustomAccentOverride,
  subscribeAccentChange,
} from '../lib/themeAccent';

interface Ripple {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  alpha: number;
}

interface TrailPoint {
  x: number;
  y: number;
  alpha: number;
  size: number;
}

interface AmbientCanvasProps {
  accentColor: string;
  isPlaying: boolean;
  dynamicMode?: boolean;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return { r: 255, g: 42, b: 59 };
  const num = parseInt(clean, 16);
  if (Number.isNaN(num)) return { r: 255, g: 42, b: 59 };
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

/**
 * Lightweight 2D Canvas ambient background.
 * - When dynamicMode is enabled: responds to touch/drag with ripples and soft trails.
 * - When dynamicMode is disabled: renders a crisp static tint with zero animation overhead.
 */
export function AmbientCanvas({ accentColor, isPlaying, dynamicMode = true }: AmbientCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const colorRef = useRef(hexToRgb(accentColor));
  const playingRef = useRef(isPlaying);

  useEffect(() => {
    const syncColor = (hex: string) => {
      colorRef.current = hexToRgb(hex);
      if (!dynamicMode) {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (canvas && ctx) {
          const w = window.innerWidth;
          const h = window.innerHeight;
          const { r, g, b } = colorRef.current;
          ctx.clearRect(0, 0, w, h);
          const grad = ctx.createRadialGradient(w * 0.72, h * 0.18, 10, w * 0.72, h * 0.18, w * 0.65);
          grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.08)`);
          grad.addColorStop(1, 'rgba(9, 9, 12, 0)');
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, w, h);
        }
      }
    };

    syncColor(hasCustomAccentOverride() ? getActiveAccentHex() : accentColor);
    const unsub = subscribeAccentChange((hex) => {
      syncColor(hex);
    });
    return unsub;
  }, [accentColor, dynamicMode]);

  useEffect(() => {
    playingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reducedMotion = motionQuery.matches;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let rafId: number | null = null;
    let isHidden = document.hidden;
    let phase = 0;

    const currentRgb = { ...colorRef.current };
    const ripples: Ripple[] = [];
    const trail: TrailPoint[] = [];
    let pointerDown = false;
    let lastTrailAt = 0;

    const drawStatic = () => {
      ctx.clearRect(0, 0, width, height);
      const { r, g, b } = colorRef.current;
      const g1 = ctx.createRadialGradient(width * 0.72, height * 0.18, 10, width * 0.72, height * 0.18, width * 0.65);
      g1.addColorStop(0, `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, 0.08)`);
      g1.addColorStop(1, 'rgba(9, 9, 12, 0)');
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, width, height);
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!dynamicMode || reducedMotion) {
        drawStatic();
      }
    };
    resize();

    if (!dynamicMode) {
      window.addEventListener('resize', resize, { passive: true });
      return () => {
        window.removeEventListener('resize', resize);
      };
    }

    const addRipple = (x: number, y: number) => {
      if (reducedMotion) return;
      ripples.push({ x, y, radius: 6, maxRadius: Math.min(260, Math.max(width, height) * 0.28), alpha: 0.22 });
      if (ripples.length > 8) ripples.shift();
    };

    const onPointerDown = (e: PointerEvent) => {
      pointerDown = true;
      addRipple(e.clientX, e.clientY);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (reducedMotion) return;
      if (!pointerDown && e.pointerType === 'touch') return;
      const now = performance.now();
      if (now - lastTrailAt < 34) return;
      lastTrailAt = now;
      trail.push({
        x: e.clientX,
        y: e.clientY,
        alpha: pointerDown ? 0.14 : 0.06,
        size: pointerDown ? 85 : 110,
      });
      if (trail.length > 14) trail.shift();
    };

    const onPointerUp = () => {
      pointerDown = false;
    };

    const tick = () => {
      if (isHidden) {
        rafId = null;
        return;
      }

      currentRgb.r += (colorRef.current.r - currentRgb.r) * 0.04;
      currentRgb.g += (colorRef.current.g - currentRgb.g) * 0.04;
      currentRgb.b += (colorRef.current.b - currentRgb.b) * 0.04;

      if (reducedMotion) {
        drawStatic();
        rafId = null;
        return;
      }

      ctx.clearRect(0, 0, width, height);

      const speed = playingRef.current ? 0.011 : 0.0025;
      phase += speed;

      const r = Math.round(currentRgb.r);
      const g = Math.round(currentRgb.g);
      const b = Math.round(currentRgb.b);

      const cx1 = width * (0.68 + Math.sin(phase) * 0.09);
      const cy1 = height * (0.2 + Math.cos(phase * 0.7) * 0.07);
      const rad1 = Math.max(width, height) * (playingRef.current ? 0.56 : 0.46);
      const glow1 = ctx.createRadialGradient(cx1, cy1, 10, cx1, cy1, rad1);
      glow1.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${playingRef.current ? 0.12 : 0.07})`);
      glow1.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, ${playingRef.current ? 0.04 : 0.02})`);
      glow1.addColorStop(1, 'rgba(9, 9, 12, 0)');
      ctx.fillStyle = glow1;
      ctx.fillRect(0, 0, width, height);

      const cx2 = width * (0.22 + Math.cos(phase * 0.6) * 0.07);
      const cy2 = height * (0.82 + Math.sin(phase * 0.8) * 0.05);
      const rad2 = Math.max(width, height) * 0.42;
      const glow2 = ctx.createRadialGradient(cx2, cy2, 10, cx2, cy2, rad2);
      glow2.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${playingRef.current ? 0.07 : 0.03})`);
      glow2.addColorStop(1, 'rgba(9, 9, 12, 0)');
      ctx.fillStyle = glow2;
      ctx.fillRect(0, 0, width, height);

      for (let i = trail.length - 1; i >= 0; i--) {
        const pt = trail[i];
        pt.alpha *= 0.92;
        if (pt.alpha < 0.004) {
          trail.splice(i, 1);
          continue;
        }
        const grad = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, pt.size);
        grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${pt.alpha})`);
        grad.addColorStop(1, 'rgba(9, 9, 12, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.size, 0, Math.PI * 2);
        ctx.fill();
      }

      for (let i = ripples.length - 1; i >= 0; i--) {
        const rip = ripples[i];
        rip.radius += (rip.maxRadius - rip.radius) * 0.065 + 0.8;
        rip.alpha *= 0.935;
        if (rip.alpha < 0.006 || rip.radius >= rip.maxRadius) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${rip.alpha})`;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(rip.x, rip.y, rip.radius, 0, Math.PI * 2);
        ctx.stroke();
      }

      rafId = window.requestAnimationFrame(tick);
    };

    const onVisibility = () => {
      isHidden = document.hidden;
      if (!isHidden && rafId === null) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
      if (reducedMotion) {
        drawStatic();
      } else if (rafId === null && !isHidden) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    window.addEventListener('resize', resize, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    motionQuery.addEventListener('change', onMotionChange);

    if (reducedMotion) {
      drawStatic();
    } else {
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('visibilitychange', onVisibility);
      motionQuery.removeEventListener('change', onMotionChange);
    };
  }, [dynamicMode]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 h-full w-full"
    />
  );
}
