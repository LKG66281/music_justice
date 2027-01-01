import { useEffect, useRef, useState } from 'react';

// 16x16 pixel-art cyber-demon robot bitmap for the startup particle reveal
// Legend: . = empty, A = armor (#1e1e26), S = light armor (#3a3a4a), R = crimson (#FF2A3B),
//         E = ember (#FF5533), C = coral (#FF7B54), W = ash (#E6E6EE), V = visor bg (#0F0F12)
const INTRO_SPRITE = [
  '..E..........E..',
  '..RE........ER..',
  '...RA.AAAA.AR...',
  '..AAAAAAAAAAAA..',
  '..AAVVVVVVVVAA..',
  '..AAVRCVVCRVAA..',
  '..AAVVVVVVVVAA..',
  '.SAARVVRRVVRAS..',
  'S.AASAAAAAAAS.AS',
  'R..AASWWWWSS..R.',
  '...AAARRRAAA....',
  '...AASEEEASAA...',
  '...A.AA..AA.A...',
  '.....AA..AA.....',
  '....SSA..ASS....',
  '....RR....RR....',
];

const INTRO_PALETTE: Record<string, string> = {
  A: '#23232D',
  S: '#47475A',
  R: '#FF2A3B',
  E: '#FF5533',
  C: '#FF7B54',
  W: '#E6E6EE',
  V: '#0F0F12',
};

interface Particle {
  hx: number;
  hy: number;
  tx: number;
  ty: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  alpha: number;
  glow: boolean;
}

const SESSION_KEY = 'justice_intro_seen_v1';

interface StartupIntroProps {
  onComplete: () => void;
}

export function StartupIntro({ onComplete }: StartupIntroProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(() => {
    if (typeof window === 'undefined') return false;
    if (new URLSearchParams(window.location.search).get('autostart') === '1') return false;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    // Skip fullscreen blackout inside embedded preview iframes or collapsed containers so content is immediately visible
    try {
      if (window.self !== window.top) return false;
    } catch {
      return false;
    }
    if (window.innerWidth < 10 || window.innerHeight < 10) return false;
    try {
      return window.sessionStorage.getItem(SESSION_KEY) !== '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!visible) {
      onComplete();
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) {
      setVisible(false);
      onComplete();
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setVisible(false);
      onComplete();
      return;
    }

    try {
      window.sessionStorage.setItem(SESSION_KEY, '1');
    } catch {
      // Ignore storage restrictions
    }

    let rafId = 0;
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (width < 10 || height < 10) {
      setVisible(false);
      onComplete();
      return;
    }
    const failsafeTimer = window.setTimeout(() => {
      setVisible(false);
      onComplete();
    }, 2350);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const gridW = INTRO_SPRITE[0].length;
    const gridH = INTRO_SPRITE.length;
    const pixelSize = Math.max(6, Math.min(12, Math.floor(Math.min(width, height) / 48)));
    const spriteW = gridW * pixelSize;
    const spriteH = gridH * pixelSize;
    const startX = width / 2 - spriteW / 2;
    const startY = height / 2 - spriteH / 2;

    // Target reform spot matches the active RobotMascot overlay resting corner
    const targetCenterX = Math.max(48, width - 80);
    const targetCenterY = height - (width >= 768 ? 116 : 162);

    const particles: Particle[] = [];
    for (let r = 0; r < gridH; r++) {
      for (let c = 0; c < gridW; c++) {
        const ch = INTRO_SPRITE[r][c];
        if (ch === '.' || !INTRO_PALETTE[ch]) continue;
        const hx = startX + c * pixelSize + pixelSize / 2;
        const hy = startY + r * pixelSize + pixelSize / 2;
        const dx = hx - width / 2;
        const dy = hy - height / 2;
        const angle = Math.atan2(dy, dx) + (Math.random() - 0.5) * 0.9;
        const speed = 260 + Math.random() * 520;
        const tx = targetCenterX + (c - gridW / 2) * 3.4;
        const ty = targetCenterY + (r - gridH / 2) * 3.4;
        particles.push({
          hx,
          hy,
          tx,
          ty,
          x: hx,
          y: hy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 40,
          size: pixelSize,
          color: INTRO_PALETTE[ch],
          alpha: 1,
          glow: ch === 'R' || ch === 'E' || ch === 'C',
        });
      }
    }

    // Add extra neon crimson/ember scatter sparks for the outward burst
    for (let i = 0; i < 42; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 340 + Math.random() * 680;
      particles.push({
        hx: width / 2,
        hy: height / 2,
        tx: targetCenterX + (Math.random() - 0.5) * 28,
        ty: targetCenterY + (Math.random() - 0.5) * 28,
        x: width / 2,
        y: height / 2,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: 3 + Math.random() * 4,
        color: i % 3 === 0 ? '#FF2A3B' : i % 3 === 1 ? '#FF5533' : '#FF7B54',
        alpha: 1,
        glow: true,
      });
    }

    const t0 = performance.now();
    const POP_END = 620;
    const BURST_END = 1480;
    const REFORM_END = 2160;

    const frame = (now: number) => {
      const elapsed = now - t0;
      ctx.clearRect(0, 0, width, height);

      // Semi-transparent backdrop sweeps transparent as particles burst outward
      let bgAlpha = 0.82;
      if (elapsed > POP_END) {
        bgAlpha = Math.max(0, 0.82 * (1 - (elapsed - POP_END) / 680));
      }
      if (bgAlpha > 0.01) {
        ctx.fillStyle = `rgba(15, 15, 18, ${bgAlpha.toFixed(3)})`;
        ctx.fillRect(0, 0, width, height);
      }

      if (elapsed <= POP_END) {
        // Phase 1: Robot pops in centered on blank obsidian canvas
        const p = elapsed / POP_END;
        const scale = p < 0.65 ? (p / 0.65) * 1.12 : 1.12 - ((p - 0.65) / 0.35) * 0.12;
        const jitter = p > 0.78 ? (Math.random() - 0.5) * 4 : 0;

        // Expanding crimson targeting frame behind robot
        ctx.save();
        ctx.strokeStyle = `rgba(255, 42, 59, ${(0.25 + p * 0.55).toFixed(2)})`;
        ctx.lineWidth = 2;
        const box = spriteW * (0.9 + p * 0.45);
        ctx.strokeRect(width / 2 - box / 2, height / 2 - box / 2, box, box);
        ctx.restore();

        ctx.save();
        ctx.translate(width / 2 + jitter, height / 2);
        ctx.scale(scale, scale);
        ctx.translate(-width / 2, -height / 2);

        for (const pt of particles) {
          if (pt.hx === width / 2 && pt.hy === height / 2) continue;
          ctx.fillStyle = pt.color;
          if (pt.glow) {
            ctx.shadowColor = '#FF2A3B';
            ctx.shadowBlur = 10;
          } else {
            ctx.shadowBlur = 0;
          }
          ctx.fillRect(
            Math.round(pt.hx - pt.size / 2),
            Math.round(pt.hy - pt.size / 2),
            Math.ceil(pt.size),
            Math.ceil(pt.size)
          );
        }
        ctx.restore();
        ctx.shadowBlur = 0;

        // Small pixel HUD tag beneath robot
        ctx.fillStyle = `rgba(230, 230, 238, ${Math.min(1, p * 1.5).toFixed(2)})`;
        ctx.font = '700 12px "Silkscreen", "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText('JUSTICE // ONLINE', width / 2, height / 2 + spriteH * 0.78);
      } else if (elapsed <= BURST_END) {
        // Phase 2: Shatter into crimson & ember pixels sweeping outward
        const dt = (elapsed - POP_END) / 1000;
        const burstRatio = (elapsed - POP_END) / (BURST_END - POP_END);
        // Subtle shockwave ring
        const ringR = burstRatio * Math.max(width, height) * 0.75;
        ctx.beginPath();
        ctx.arc(width / 2, height / 2, ringR, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 42, 59, ${(1 - burstRatio) * 0.45})`;
        ctx.lineWidth = 3;
        ctx.stroke();

        for (const pt of particles) {
          const drag = 1 - burstRatio * 0.35;
          pt.x = pt.hx + pt.vx * dt * drag;
          pt.y = pt.hy + pt.vy * dt * drag;
          const sz = Math.max(2, pt.size * (1 - burstRatio * 0.35));
          ctx.fillStyle = pt.color;
          ctx.globalAlpha = Math.max(0.25, 1 - burstRatio * 0.45);
          if (pt.glow) {
            ctx.shadowColor = pt.color;
            ctx.shadowBlur = 10;
          } else {
            ctx.shadowBlur = 0;
          }
          ctx.fillRect(Math.round(pt.x - sz / 2), Math.round(pt.y - sz / 2), Math.ceil(sz), Math.ceil(sz));
        }
        ctx.globalAlpha = 1;
        ctx.shadowBlur = 0;
      } else if (elapsed <= REFORM_END) {
        // Phase 3: Reverse pulse gathers particles back toward active overlay robot position
        const rp = (elapsed - BURST_END) / (REFORM_END - BURST_END);
        const eased = 1 - Math.pow(1 - rp, 3);
        const dtBurst = (BURST_END - POP_END) / 1000;

        for (const pt of particles) {
          const bx = pt.hx + pt.vx * dtBurst * 0.65;
          const by = pt.hy + pt.vy * dtBurst * 0.65;
          const cx = bx + (pt.tx - bx) * eased;
          const cy = by + (pt.ty - by) * eased;
          const sz = Math.max(2, pt.size * (0.65 - eased * 0.25));
          ctx.fillStyle = pt.color;
          ctx.globalAlpha = Math.max(0, 1 - Math.pow(rp, 3));
          ctx.shadowColor = pt.glow ? '#FF2A3B' : 'transparent';
          ctx.shadowBlur = pt.glow ? 8 : 0;
          ctx.fillRect(Math.round(cx - sz / 2), Math.round(cy - sz / 2), Math.ceil(sz), Math.ceil(sz));
        }
        ctx.globalAlpha = 1;
        ctx.shadowBlur = 0;

        // Crisp pulse at destination as particles converge
        if (rp > 0.6) {
          const ringP = (rp - 0.6) / 0.4;
          ctx.beginPath();
          ctx.arc(targetCenterX, targetCenterY, 8 + ringP * 44, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(255, 85, 51, ${(1 - ringP) * 0.7})`;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      } else {
        setVisible(false);
        onComplete();
        return;
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.clearTimeout(failsafeTimer);
      window.cancelAnimationFrame(rafId);
    };
  }, [visible, onComplete]);

  if (!visible) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pixelated pointer-events-none fixed inset-0 z-[100] h-screen w-screen"
    />
  );
}
