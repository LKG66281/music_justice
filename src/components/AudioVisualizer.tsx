import { useEffect, useRef } from 'react';
import { usePlayer } from '../context/PlayerContext';

interface AudioVisualizerProps {
  className?: string;
  bars?: number;
}

export function AudioVisualizer({ className = 'h-16 w-full', bars = 36 }: AudioVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { isPlaying, getFrequencyData, accentColor } = usePlayer();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const buffer = new Uint8Array(new ArrayBuffer(64));
    let rafId: number | null = null;

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(1, Math.floor(rect.width * dpr));
      const targetH = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const w = rect.width;
      const h = rect.height;
      ctx.clearRect(0, 0, w, h);

      const hasData = isPlaying && !motionQuery.matches && getFrequencyData(buffer);
      const gap = 3;
      const barWidth = Math.max(2, (w - gap * (bars - 1)) / bars);

      for (let i = 0; i < bars; i++) {
        const idx = Math.floor((i / bars) * (buffer.length * 0.72));
        const raw = hasData ? buffer[idx] / 255 : 0.06;
        const barHeight = Math.max(3, raw * (h - 6));
        const x = i * (barWidth + gap);
        const y = (h - barHeight) / 2;

        ctx.fillStyle = hasData ? accentColor : 'rgba(255, 255, 255, 0.10)';
        ctx.globalAlpha = hasData ? 0.35 + raw * 0.65 : 0.5;
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barHeight, 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      if (isPlaying && !motionQuery.matches && !document.hidden) {
        rafId = window.requestAnimationFrame(render);
      }
    };

    render();

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [isPlaying, getFrequencyData, accentColor, bars]);

  return (
    <canvas
      ref={canvasRef}
      aria-label="Live audio spectrum visualizer"
      className={className}
    />
  );
}
