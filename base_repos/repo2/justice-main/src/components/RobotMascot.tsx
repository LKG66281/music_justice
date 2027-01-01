import { Mic, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { VoiceMode } from '../hooks/useWakeWordVoice';
import type { RobotMood } from '../lib/moodPrompts';
import {
  ROBOT_COMMAND_EVENT,
  type RobotCommandEventDetail,
  type RobotCompanionCommand,
} from '../lib/robotEvents';
import {
  playBounceSound,
  playFireballSound,
  playLightningSound,
  playPortalSound,
  playSlashSound,
  playThrowSound,
  playVoiceChime,
} from '../lib/voiceAssistant';
import { ROBOT_LIGHTNING_EVENT, type RobotLightningEventDetail } from './RobotModeToggle';

type RobotMode = 'normal' | 'dynamic';
type DynamicEventKind =
  | 'trex_duel'
  | 'crow_duel'
  | 'boss_katana_portal'
  | 'bird_transform'
  | 'elephant_overdrive'
  | 'girl_visit'
  | 'coffee_hangout'
  | 'party_dance';

type EnemyKind = 'crow' | 'trex' | 'boss_robot' | 'elephant';
type WeaponKind = 'bolt' | 'arc' | 'fireball' | 'shockring' | 'feather' | 'heart_bolt';
type FriendActivity = 'idle' | 'coffee' | 'dance' | 'assist_fight' | 'leaving';
type FriendExpression = 'normal' | 'happy' | 'blush' | 'sip' | 'fight';

interface ActiveEnemy {
  id: number;
  kind: EnemyKind;
  x: number;
  y: number; // px from bottom floor upward
  facing: -1 | 1;
  animFrame: number;
  jawOpen?: boolean;
  charging?: boolean;
  swingingKatana?: boolean;
  hitFlash?: boolean;
}

interface FriendCompanionState {
  active: boolean;
  x: number;
  y: number; // px from bottom floor upward
  facing: -1 | 1;
  targetX: number | null;
  targetY: number | null;
  stayUntil: number;
  activity: FriendActivity;
  expr: FriendExpression;
  sipping: boolean;
}

interface CoffeeTableState {
  x: number; // viewport left edge of table center-anchor
  endsAt: number;
  sipPhase: number;
}

interface ActiveProjectile {
  kind: WeaponKind;
  fromX: number;
  fromY: number; // viewport top-left
  toX: number;
  toY: number;
  progress: number;
  color: string;
}

interface PortalFX {
  id: number;
  x: number; // viewport left
  bottomY: number; // px from bottom floor upward
  scale: number;
  color: string;
}

interface SlashFX {
  id: number;
  x: number; // viewport left
  y: number; // viewport top
  angle: number;
  size: number;
  color: string;
}

interface LightningBoltFX {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
}

interface Spark {
  x: number;
  y: number; // viewport top-left coords
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
}

interface RobotMascotProps {
  isOpen: boolean;
  isPlaying: boolean;
  hasBottomPlayer: boolean;
  robotMode?: RobotMode;
  dynamicMode?: boolean;
  mood?: RobotMood;
  danceNonce?: number;
  voiceMode: VoiceMode;
  liveTranscript: string;
  silenceProgress: number;
  statusText?: string | null;
  onTap: () => void;
  onPositionChange?: (xPx: number) => void;
}

const GRAVITY = 2150;
const FLOOR_BOUNCE = 0.54;
const WALL_BOUNCE = 0.62;
const FLOOR_FRICTION = 0.78;
const ROBOT_WIDTH = 94;
const ROBOT_HEIGHT = 96;
const GIRL_WIDTH = 82;
const TABLE_WIDTH = 114;
const DANCE_STYLES_COUNT = 5;
const DANCE_STEP_INTERVAL_MS = 2200;
const DANCE_DURATION_MS = 16500;

let cachedSafeBottom: number | null = null;
function getSafeAreaBottomPx(): number {
  if (typeof document === 'undefined' || !document.body) return 0;
  if (cachedSafeBottom !== null) return cachedSafeBottom;
  try {
    const probe = document.createElement('div');
    probe.style.cssText =
      'position:fixed;bottom:0;height:env(safe-area-inset-bottom,0px);pointer-events:none;visibility:hidden;';
    document.body.appendChild(probe);
    const val = probe.getBoundingClientRect().height || 0;
    document.body.removeChild(probe);
    cachedSafeBottom = Number.isFinite(val) ? val : 0;
    return cachedSafeBottom;
  } catch {
    return 0;
  }
}

function getFloorOffsetPx(hasBottomPlayer: boolean): number {
  const isDesktop = typeof window !== 'undefined' ? window.innerWidth >= 768 : true;
  if (isDesktop) {
    return hasBottomPlayer ? 84 : 20;
  }
  const safeBottom = getSafeAreaBottomPx();
  return hasBottomPlayer ? 124 + safeBottom : 68 + safeBottom;
}

function getMoodBirdDurationMs(mood: RobotMood): number {
  if (mood === 'chill' || mood === 'sad') {
    return 26000 + Math.round(Math.random() * 14000); // 26–40s chill flight
  }
  if (mood === 'happy' || mood === 'neutral') {
    return 20000 + Math.round(Math.random() * 12000); // 20–32s soaring
  }
  return 17000 + Math.round(Math.random() * 9000); // 17–26s swift flight
}

/** 1. Pixel-Art Shadow Crow */
function PixelCrowSprite({ flap }: { flap: boolean }) {
  return (
    <svg viewBox="0 0 24 18" width="78" height="58" className="pixelated drop-shadow-[0_6px_12px_rgba(0,0,0,0.85)]" shapeRendering="crispEdges" aria-hidden="true">
      {flap ? (
        <>
          <rect x="1" y="1" width="7" height="3" fill="#16161C" />
          <rect x="3" y="3" width="6" height="4" fill="#2C2C36" />
          <rect x="1" y="4" width="2" height="2" fill="#FF2A3B" />
          <rect x="16" y="1" width="7" height="3" fill="#16161C" />
          <rect x="15" y="3" width="6" height="4" fill="#2C2C36" />
          <rect x="21" y="4" width="2" height="2" fill="#FF2A3B" />
        </>
      ) : (
        <>
          <rect x="0" y="9" width="8" height="3" fill="#16161C" />
          <rect x="3" y="7" width="6" height="3" fill="#2C2C36" />
          <rect x="16" y="9" width="8" height="3" fill="#16161C" />
          <rect x="15" y="7" width="6" height="3" fill="#2C2C36" />
        </>
      )}
      <rect x="8" y="6" width="8" height="7" fill="#16161C" />
      <rect x="9" y="7" width="6" height="5" fill="#2C2C36" />
      <rect x="11" y="4" width="5" height="4" fill="#16161C" />
      <rect x="16" y="5" width="5" height="2" fill="#FF5533" />
      <rect x="19" y="7" width="2" height="1" fill="#FF7B54" />
      <rect x="13" y="5" width="2" height="2" fill="#FF2A3B" />
      <rect x="4" y="11" width="4" height="2" fill="#16161C" />
      <rect x="2" y="12" width="3" height="2" fill="#4A0E16" />
    </svg>
  );
}

/** 2. Towering Cyber T-Rex Pixel Boss */
function PixelTRexSprite({ step, jawOpen, charging }: { step: boolean; jawOpen?: boolean; charging?: boolean }) {
  return (
    <svg viewBox="0 0 36 30" width="132" height="110" className="pixelated drop-shadow-[0_10px_18px_rgba(0,0,0,0.9)]" shapeRendering="crispEdges" aria-hidden="true">
      <rect x="0" y="15" width="5" height="4" fill="#1A1A23" />
      <rect x="4" y="13" width="6" height="6" fill="#23232F" />
      <rect x="2" y="13" width="2" height="2" fill="#FF2A3B" />
      <rect x="6" y="11" width="2" height="2" fill="#FF5533" />
      <rect x="9" y="11" width="12" height="11" fill="#1C1C26" />
      <rect x="11" y="13" width="8" height="8" fill="#2C2C3A" />
      <rect x="13" y="15" width="5" height="5" fill="#4A0E16" />
      <rect x="15" y="16" width="3" height="3" fill={charging ? '#FF7B54' : '#FF2A3B'} />
      <rect x="10" y="8" width="2" height="3" fill="#FF2A3B" />
      <rect x="13" y="7" width="2" height="4" fill="#FF5533" />
      <rect x="16" y="6" width="2" height="5" fill="#FF2A3B" />
      <rect x="20" y="15" width="4" height="2" fill="#47475A" />
      <rect x="23" y="16" width="2" height="2" fill="#FF5533" />
      <rect x="19" y="3" width="13" height="6" fill="#1C1C26" />
      <rect x="20" y="4" width="11" height="4" fill="#2C2C3A" />
      <rect x="22" y="1" width="2" height="2" fill="#FF2A3B" />
      <rect x="26" y="4" width="3" height="2" fill="#FF2A3B" />
      <rect x="27" y="4" width="1" height="1" fill="#FF7B54" />
      <rect x="23" y="9" width="1" height="2" fill="#E6E6EE" />
      <rect x="26" y="9" width="1" height="2" fill="#E6E6EE" />
      <rect x="29" y="9" width="1" height="2" fill="#E6E6EE" />
      <g transform={jawOpen ? 'translate(0, 3)' : 'translate(0, 0)'}>
        <rect x="21" y="10" width="11" height="3" fill="#16161C" />
        <rect x="24" y="9" width="1" height="1" fill="#E6E6EE" />
        <rect x="28" y="9" width="1" height="1" fill="#E6E6EE" />
      </g>
      {(jawOpen || charging) && (
        <>
          <rect x="29" y="9" width="5" height="4" fill="#FF5533" />
          <rect x="31" y="10" width="4" height="3" fill="#FF7B54" />
          <rect x="32" y="10" width="2" height="2" fill="#FFF1B8" />
        </>
      )}
      <rect x="10" y={step ? '21' : '22'} width="4" height="7" fill="#16161C" />
      <rect x="10" y={step ? '27' : '28'} width="5" height="2" fill="#FF2A3B" />
      <rect x="16" y={step ? '22' : '21'} width="4" height="7" fill="#23232F" />
      <rect x="16" y={step ? '28' : '27'} width="5" height="2" fill="#FF2A3B" />
    </svg>
  );
}

/** 3. Giant Enemy Boss Robot with Katana */
function PixelBossRobotSprite({ swinging, hitFlash }: { swinging?: boolean; hitFlash?: boolean }) {
  return (
    <svg
      viewBox="0 0 36 38"
      width="124"
      height="132"
      className={`pixelated drop-shadow-[0_10px_20px_rgba(0,0,0,0.9)] ${hitFlash ? 'brightness-150' : ''}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <rect x="9" y="1" width="3" height="4" fill="#FF5533" />
      <rect x="24" y="1" width="3" height="4" fill="#FF5533" />
      <rect x="11" y="4" width="14" height="9" fill="#181822" />
      <rect x="10" y="6" width="16" height="5" fill="#252534" />
      <rect x="12" y="7" width="12" height="4" fill="#0F0F12" />
      <rect x="13" y="8" width="4" height="2" fill="#FF5533" />
      <rect x="19" y="8" width="4" height="2" fill="#FF5533" />
      <rect x="4" y="13" width="6" height="6" fill="#2C2C36" />
      <rect x="26" y="13" width="6" height="6" fill="#2C2C36" />
      <rect x="5" y="12" width="3" height="2" fill="#FF2A3B" />
      <rect x="28" y="12" width="3" height="2" fill="#FF2A3B" />
      <rect x="10" y="13" width="16" height="12" fill="#1D1D28" />
      <rect x="12" y="15" width="12" height="8" fill="#121218" />
      <rect x="15" y="17" width="6" height="4" fill="#FF5533" />
      <rect x="17" y="18" width="2" height="2" fill="#FFF1B8" />
      <rect x="10" y="25" width="5" height="10" fill="#252534" />
      <rect x="21" y="25" width="5" height="10" fill="#252534" />
      <rect x="9" y="34" width="6" height="3" fill="#FF2A3B" />
      <rect x="21" y="34" width="6" height="3" fill="#FF2A3B" />
      <g transform={swinging ? 'translate(28, 16) rotate(42 0 0)' : 'translate(28, 14) rotate(-25 0 0)'}>
        <rect x="0" y="0" width="3" height="5" fill="#47475A" />
        <rect x="-1" y="0" width="5" height="2" fill="#FF7B54" />
        <rect x="1" y="-14" width="2" height="14" fill="#FF2A3B" />
        <rect x="2" y="-14" width="1" height="14" fill="#FFF1B8" />
      </g>
    </svg>
  );
}

/** 4. Armored Cyber-Elephant Boss */
function PixelElephantSprite({ step, charging }: { step: boolean; charging?: boolean }) {
  return (
    <svg viewBox="0 0 36 28" width="132" height="102" className="pixelated drop-shadow-[0_10px_18px_rgba(0,0,0,0.9)]" shapeRendering="crispEdges" aria-hidden="true">
      <rect x="4" y="6" width="19" height="13" fill="#232330" />
      <rect x="6" y="8" width="15" height="9" fill="#313142" />
      <rect x="9" y="5" width="8" height="3" fill="#FF2A3B" />
      <rect x="12" y="10" width="4" height="4" fill={charging ? '#FF7B54' : '#FF2A3B'} />
      <rect x="1" y="10" width="3" height="2" fill="#16161C" />
      <rect x="0" y="12" width="2" height="3" fill="#FF5533" />
      <rect x="18" y="4" width="10" height="11" fill="#1A1A24" />
      <rect x="15" y="5" width="5" height="9" fill="#4A0E16" />
      <rect x="16" y="6" width="3" height="7" fill="#2C2C36" />
      <rect x="24" y="7" width="3" height="2" fill="#FF2A3B" />
      <rect x="25" y="13" width="6" height="2" fill="#E6E6EE" />
      <rect x="30" y="11" width="3" height="2" fill="#FF7B54" />
      <rect x="28" y="8" width="4" height="7" fill="#2C2C36" />
      <rect x="31" y={charging ? '5' : '7'} width="4" height="3" fill="#3E3E4D" />
      {charging && <rect x="34" y="4" width="3" height="4" fill="#FF5533" />}
      <rect x="5" y={step ? '19' : '20'} width="4" height="7" fill="#16161C" />
      <rect x="5" y="25" width="4" height="2" fill="#FF2A3B" />
      <rect x="11" y={step ? '20' : '19'} width="4" height="7" fill="#252532" />
      <rect x="11" y="25" width="4" height="2" fill="#FF2A3B" />
      <rect x="18" y={step ? '19' : '20'} width="4" height="7" fill="#16161C" />
      <rect x="18" y="25" width="4" height="2" fill="#FF2A3B" />
      <rect x="23" y={step ? '20' : '19'} width="4" height="7" fill="#252532" />
      <rect x="23" y="25" width="4" height="2" fill="#FF2A3B" />
    </svg>
  );
}

/** 5. Crimson Phoenix / Falcon Bird Transformation Sprite */
function PixelBirdFormSprite({ flap }: { flap: boolean }) {
  return (
    <svg viewBox="0 0 32 22" width="90" height="62" className="pixelated drop-shadow-[0_8px_16px_rgba(255,42,59,0.55)]" shapeRendering="crispEdges" aria-hidden="true">
      {flap ? (
        <>
          <rect x="3" y="1" width="12" height="3" fill="#FF2A3B" />
          <rect x="6" y="4" width="10" height="4" fill="#16161C" />
          <rect x="1" y="3" width="4" height="2" fill="#FF7B54" />
          <rect x="16" y="1" width="10" height="3" fill="#FF2A3B" />
          <rect x="15" y="4" width="8" height="4" fill="#2C2C36" />
        </>
      ) : (
        <>
          <rect x="4" y="12" width="11" height="4" fill="#16161C" />
          <rect x="2" y="15" width="9" height="3" fill="#FF2A3B" />
          <rect x="16" y="12" width="9" height="4" fill="#2C2C36" />
          <rect x="18" y="15" width="7" height="2" fill="#FF5533" />
        </>
      )}
      <rect x="0" y="9" width="7" height="3" fill="#FF5533" />
      <rect x="2" y="11" width="6" height="2" fill="#FF7B54" />
      <rect x="9" y="8" width="13" height="6" fill="#16161C" />
      <rect x="11" y="9" width="9" height="4" fill="#2C2C36" />
      <rect x="14" y="10" width="4" height="2" fill="#FF2A3B" />
      <rect x="20" y="5" width="7" height="6" fill="#16161C" />
      <rect x="19" y="3" width="3" height="2" fill="#FF2A3B" />
      <rect x="24" y="7" width="2" height="2" fill="#FF7B54" />
      <rect x="27" y="7" width="5" height="3" fill="#FF5533" />
      <rect x="30" y="10" width="2" height="1" fill="#FFF1B8" />
    </svg>
  );
}

/** 6. Pixel Coffee Table + Twin Cafe Stools + Steaming Coffee Cups */
function PixelCoffeeTableSprite({ sipPhase }: { sipPhase: number }) {
  const steamOffset = sipPhase % 2;
  return (
    <div className="relative flex flex-col items-center">
      {/* Pixel Steam wisps floating over table */}
      <div className="pointer-events-none mb-0.5 flex gap-10">
        <span className="animate-coffee-steam h-2 w-1.5 bg-[#E6E6EE]/70" />
        <span className="animate-coffee-steam h-2 w-1.5 bg-[#FF7B54]/75 [animation-delay:650ms]" />
      </div>
      <svg
        viewBox="0 0 38 22"
        width="114"
        height="66"
        className="pixelated drop-shadow-[0_10px_18px_rgba(0,0,0,0.85)]"
        shapeRendering="crispEdges"
        aria-hidden="true"
      >
        {/* Left & Right Cafe Stools */}
        <rect x="1" y="14" width="6" height="2" fill="#FF2A3B" />
        <rect x="2" y="16" width="4" height="1" fill="#2C2C36" />
        <rect x="3" y="17" width="2" height="4" fill="#1C1C24" />
        <rect x="2" y="21" width="4" height="1" fill="#47475A" />

        <rect x="31" y="14" width="6" height="2" fill="#FF4D8D" />
        <rect x="32" y="16" width="4" height="1" fill="#2C2C36" />
        <rect x="33" y="17" width="2" height="4" fill="#1C1C24" />
        <rect x="32" y="21" width="4" height="1" fill="#47475A" />

        {/* Coffee Mugs resting on table (plus subtle coaster plates) */}
        <rect x="10" y="6" width="5" height="1" fill="#7E7E90" />
        <rect x="11" y="3" width="3" height="3" fill="#E6E6EE" />
        <rect x="12" y="4" width="2" height="1" fill="#FF5533" />
        <rect x="10" y="4" width="1" height="1" fill="#E6E6EE" />
        {/* Warm Steam dots */}
        <rect x="12" y={steamOffset === 0 ? '1' : '0'} width="1" height="1" fill="#E6E6EE" opacity="0.8" />

        <rect x="23" y="6" width="5" height="1" fill="#7E7E90" />
        <rect x="24" y="3" width="3" height="3" fill="#FF7B54" />
        <rect x="24" y="4" width="2" height="1" fill="#FFF1B8" />
        <rect x="27" y="4" width="1" height="1" fill="#FF7B54" />
        <rect x="25" y={steamOffset === 0 ? '0' : '1'} width="1" height="1" fill="#FFF1B8" opacity="0.8" />

        {/* Center Dessert / Cyber-Croissant Plate */}
        <rect x="17" y="5" width="4" height="2" fill="#47475A" />
        <rect x="18" y="4" width="2" height="1" fill="#FF7B54" />

        {/* Tabletop */}
        <rect x="7" y="7" width="24" height="2" fill="#3E3E4D" />
        <rect x="8" y="9" width="22" height="2" fill="#1C1C24" />
        <rect x="9" y="8" width="20" height="1" fill="#FF5533" opacity="0.45" />

        {/* Pedestal & Weighted Base */}
        <rect x="18" y="11" width="2" height="9" fill="#2C2C36" />
        <rect x="17" y="12" width="4" height="2" fill="#16161C" />
        <rect x="13" y="20" width="12" height="2" fill="#16161C" />
        <rect x="14" y="21" width="10" height="1" fill="#FF2A3B" />
      </svg>
    </div>
  );
}

/** 7. Companion Cyber Girl Robot Sprite (obsidian + coral-rose + pigtails + visor) */
function PixelGirlRobotSprite({
  expr,
  isDancing,
  danceStep,
  wingFrame,
  blink,
  facing,
  isDrinkingCoffee,
  isSipping,
  isAssistFight,
}: {
  expr: FriendExpression;
  isDancing: boolean;
  danceStep: number;
  wingFrame: 0 | 1;
  blink: boolean;
  facing: -1 | 1;
  isDrinkingCoffee: boolean;
  isSipping: boolean;
  isAssistFight: boolean;
}) {
  const wingY = wingFrame === 0 ? -1 : 1;
  const pose = isDancing ? danceStep % 5 : -1;

  return (
    <svg
      viewBox="-10 -4 48 34"
      width={GIRL_WIDTH}
      height="74"
      className="pixelated overflow-visible drop-shadow-[0_8px_16px_rgba(0,0,0,0.85)]"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {/* Sleek Cyber Fairy-Thruster Wings */}
      <g transform={`translate(0, ${wingY})`}>
        <rect x="-5" y="7" width="8" height="3" fill="#23232F" />
        <rect x="-7" y="8" width="5" height="2" fill="#FF4D8D" />
        <rect x="-5" y="11" width="6" height="2" fill="#FF7B54" opacity="0.85" />
        <rect x="25" y="7" width="8" height="3" fill="#23232F" />
        <rect x="30" y="8" width="5" height="2" fill="#FF4D8D" />
        <rect x="27" y="11" width="6" height="2" fill="#FF7B54" opacity="0.85" />
      </g>

      {/* Twin Cyber Pigtails & Cat-Ear / Headphone Crest */}
      <rect x="6" y="0" width="2" height="3" fill="#FF4D8D" />
      <rect x="8" y="2" width="2" height="2" fill="#FF7B54" />
      <rect x="20" y="0" width="2" height="3" fill="#FF4D8D" />
      <rect x="18" y="2" width="2" height="2" fill="#FF7B54" />

      {/* Side Twin Pigtails */}
      <rect x="2" y="7" width="3" height="6" fill="#252534" />
      <rect x="1" y="12" width="3" height="5" fill="#FF4D8D" />
      <rect x="2" y="17" width="2" height="2" fill="#FF7B54" />

      <rect x="23" y="7" width="3" height="6" fill="#252534" />
      <rect x="24" y="12" width="3" height="5" fill="#FF4D8D" />
      <rect x="24" y="17" width="2" height="2" fill="#FF7B54" />

      {/* Head Armor & Heart/Star Crest */}
      <rect x="7" y="4" width="14" height="2" fill="#47475A" />
      <rect x="5" y="6" width="18" height="9" fill="#16161C" />
      <rect x="13" y="4" width="2" height="2" fill="#FF4D8D" />

      {/* Visor */}
      <rect x="7" y="7" width="14" height="7" fill="#0F0F12" />

      {/* Expressions */}
      {isDancing || expr === 'happy' ? (
        <>
          {/* Joyful curved eyes ^_^ */}
          <rect x="9" y="9" width="1" height="1" fill="#FF7B54" />
          <rect x="10" y="8" width="1" height="1" fill="#FF4D8D" />
          <rect x="11" y="9" width="1" height="1" fill="#FF7B54" />
          <rect x="16" y="9" width="1" height="1" fill="#FF7B54" />
          <rect x="17" y="8" width="1" height="1" fill="#FF4D8D" />
          <rect x="18" y="9" width="1" height="1" fill="#FF7B54" />
          {/* Rosy blush */}
          <rect x="8" y="11" width="2" height="1" fill="#FF4D8D" opacity="0.7" />
          <rect x="18" y="11" width="2" height="1" fill="#FF4D8D" opacity="0.7" />
          <rect x="12" y="12" width="4" height="1" fill="#FF7B54" />
        </>
      ) : expr === 'fight' || isAssistFight ? (
        <>
          <rect x="9" y="9" width="3" height="2" fill="#FF2A3B" />
          <rect x="16" y="9" width="3" height="2" fill="#FF2A3B" />
          <rect x="12" y="12" width="4" height="1" fill="#FF5533" />
        </>
      ) : expr === 'sip' || isDrinkingCoffee ? (
        <>
          {/* Cozy happy sipping eyes */}
          <rect x="9" y="10" width="3" height="1" fill="#FF7B54" />
          <rect x="16" y="10" width="3" height="1" fill="#FF7B54" />
          <rect x="8" y="11" width="2" height="1" fill="#FF4D8D" opacity="0.8" />
          <rect x="18" y="11" width="2" height="1" fill="#FF4D8D" opacity="0.8" />
          <rect x="13" y="12" width="2" height="1" fill="#FFF1B8" />
        </>
      ) : (
        <>
          {blink ? (
            <>
              <rect x="9" y="10" width="3" height="1" fill="#FF4D8D" />
              <rect x="16" y="10" width="3" height="1" fill="#FF4D8D" />
            </>
          ) : (
            <>
              <rect x="9" y="8" width="3" height="3" fill="#FF4D8D" />
              <rect x="10" y="8" width="1" height="1" fill="#FFF1B8" />
              <rect x="16" y="8" width="3" height="3" fill="#FF4D8D" />
              <rect x="17" y="8" width="1" height="1" fill="#FFF1B8" />
            </>
          )}
          <rect x="8" y="11" width="2" height="1" fill="#FF7B54" opacity="0.6" />
          <rect x="18" y="11" width="2" height="1" fill="#FF7B54" opacity="0.6" />
          <rect x="12" y="12" width="4" height="1" fill="#FF7B54" />
        </>
      )}

      {/* Sleek Cyber Jacket & Glowing Heart Core */}
      <rect x="8" y="15" width="12" height="7" fill="#23232D" />
      <rect x="10" y="16" width="8" height="5" fill="#16161C" />
      <rect x="12" y="17" width="4" height="3" fill="#FF4D8D" />
      <rect x="13" y="18" width="2" height="1" fill="#FFF1B8" />

      {/* Stylish flared skirt trim */}
      <rect x="7" y="21" width="14" height="2" fill="#FF4D8D" opacity="0.9" />

      {/* Arms tailored by Activity or Dance Step */}
      {isDrinkingCoffee ? (
        <g transform={facing === -1 ? 'translate(0, 0)' : 'translate(22, 0)'}>
          <rect x={facing === -1 ? '3' : '0'} y={isSipping ? '13' : '16'} width="3" height="3" fill="#FF7B54" />
          <rect x={facing === -1 ? '2' : '1'} y={isSipping ? '14' : '17'} width="2" height="2" fill="#FFF1B8" />
        </g>
      ) : isAssistFight ? (
        <g transform={facing === 1 ? 'translate(20, 16)' : 'translate(-2, 16)'}>
          <rect x="0" y="0" width="7" height="2" fill="#FF4D8D" />
          <rect x={facing === 1 ? '6' : '-2'} y="-1" width="3" height="4" fill="#FFF1B8" />
        </g>
      ) : isDancing ? (
        <>
          {/* Dynamic partner dance arm poses across 5 steps */}
          <rect
            x="4"
            y={pose === 0 || pose === 2 ? '11' : pose === 1 ? '14' : pose === 3 ? '17' : '13'}
            width="3"
            height="4"
            fill="#FF4D8D"
          />
          <rect
            x="21"
            y={pose === 0 || pose === 4 ? '11' : pose === 1 ? '17' : pose === 2 ? '12' : '15'}
            width="3"
            height="4"
            fill="#FF7B54"
          />
          {/* Floating Pixel Note */}
          <rect x="24" y="0" width="2" height="4" fill="#FF4D8D" />
          <rect x="23" y="3" width="2" height="2" fill="#FFF1B8" />
        </>
      ) : (
        <>
          <rect x="5" y="16" width="3" height="4" fill="#2C2C36" />
          <rect x="20" y="16" width="3" height="4" fill="#2C2C36" />
        </>
      )}

      {/* Cyber Legs & Boots */}
      <rect x="10" y="23" width="3" height="4" fill="#2C2C36" />
      <rect x="15" y="23" width="3" height="4" fill="#2C2C36" />
      <rect x="9" y="27" width="4" height="2" fill="#FF4D8D" />
      <rect x="15" y="27" width="4" height="2" fill="#FF4D8D" />
    </svg>
  );
}

/** 8. Main Demon Robot Pixel Sprite with Wings, Katana, Coffee Mug & 5-Step Dance Poses */
function DemonRobotPixelSprite({
  mood,
  voiceMode,
  isPlaying,
  isDancing,
  danceStep,
  isVictory,
  isCharging,
  isOverdrive,
  isBlocking,
  isLagged,
  hasKatana,
  isDrinkingCoffee,
  isSipping,
  isBounced,
  isThrown,
  blink,
  eqPulse,
  wingFrame,
  scanOffset,
  facing,
  showCannon,
}: {
  mood: RobotMood;
  voiceMode: VoiceMode;
  isPlaying: boolean;
  isDancing: boolean;
  danceStep: number;
  isVictory: boolean;
  isCharging: boolean;
  isOverdrive: boolean;
  isBlocking: boolean;
  isLagged: boolean;
  hasKatana: boolean;
  isDrinkingCoffee: boolean;
  isSipping: boolean;
  isBounced: boolean;
  isThrown: boolean;
  blink: boolean;
  eqPulse: number;
  wingFrame: 0 | 1;
  scanOffset: number;
  facing: -1 | 1;
  showCannon: boolean;
}) {
  const isListening = voiceMode === 'listening';
  const isSearching = voiceMode === 'searching';
  const isThinking = voiceMode === 'thinking';
  const isSpeaking = voiceMode === 'speaking';

  const hornGlow =
    isListening || isDancing || isCharging || isVictory || isOverdrive || mood === 'intense';
  const eyeColor =
    isListening || isCharging || isOverdrive
      ? '#FF2A3B'
      : mood === 'sad'
      ? '#7FA8D9'
      : mood === 'chill' || mood === 'happy' || isVictory || isDrinkingCoffee
      ? '#FF7B54'
      : '#FF2A3B';

  const wingY = wingFrame === 0 ? -2 : 1;
  const wingSpread = isOverdrive || isCharging || isDancing || isVictory ? 1 : 0;
  const pose = isDancing ? danceStep % 5 : -1;

  return (
    <svg
      viewBox="-14 -3 56 34"
      width="94"
      height="80"
      className="pixelated overflow-visible drop-shadow-[0_8px_16px_rgba(0,0,0,0.85)]"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {isBlocking && (
        <rect x="2" y="2" width="24" height="26" fill="none" stroke="#FF7B54" strokeWidth="1.5" opacity="0.85" />
      )}
      {isOverdrive && (
        <rect x="-2" y="0" width="32" height="29" fill="none" stroke="#FF2A3B" strokeWidth="1.5" opacity="0.7" />
      )}

      {/* HUGE Layered Cyber-Demon Bat Wings */}
      <g transform={`translate(${wingSpread ? -1 : 0}, ${wingY})`}>
        <rect x="-12" y="4" width="6" height="2" fill="#FF2A3B" />
        <rect x="-13" y="6" width="5" height="2" fill="#FF5533" />
        <rect x="-9" y="6" width="14" height="3" fill="#16161C" />
        <rect x="-12" y="8" width="16" height="4" fill="#23232F" />
        <rect x="-9" y="12" width="12" height="3" fill="#4A0E16" />
        <rect x="-13" y="10" width="4" height="3" fill="#FF2A3B" opacity={hornGlow || isPlaying ? 0.95 : 0.65} />
        <rect x="-6" y="15" width="4" height="2" fill="#FF5533" opacity={hornGlow || isPlaying ? 0.9 : 0.5} />
        <rect x="-1" y="16" width="3" height="2" fill="#2C2C36" />
      </g>
      <g transform={`translate(${wingSpread ? 1 : 0}, ${wingY})`}>
        <rect x="34" y="4" width="6" height="2" fill="#FF2A3B" />
        <rect x="36" y="6" width="5" height="2" fill="#FF5533" />
        <rect x="23" y="6" width="14" height="3" fill="#16161C" />
        <rect x="24" y="8" width="16" height="4" fill="#23232F" />
        <rect x="25" y="12" width="12" height="3" fill="#4A0E16" />
        <rect x="37" y="10" width="4" height="3" fill="#FF2A3B" opacity={hornGlow || isPlaying ? 0.95 : 0.65} />
        <rect x="30" y="15" width="4" height="2" fill="#FF5533" opacity={hornGlow || isPlaying ? 0.9 : 0.5} />
        <rect x="26" y="16" width="3" height="2" fill="#2C2C36" />
      </g>

      {/* Sharp curved twin demon horns */}
      <rect x="6" y="-1" width="2" height="3" fill="#FF7B54" />
      <rect x="7" y="2" width="2" height="3" fill="#FF2A3B" />
      <rect x="9" y="4" width="2" height="3" fill={hornGlow ? '#FF2A3B' : '#4A0E16'} />

      <rect x="20" y="-1" width="2" height="3" fill="#FF7B54" />
      <rect x="19" y="2" width="2" height="3" fill="#FF2A3B" />
      <rect x="17" y="4" width="2" height="3" fill={hornGlow ? '#FF2A3B' : '#4A0E16'} />

      {/* Head armor outer frame */}
      <rect x="6" y="5" width="16" height="2" fill="#47475A" />
      <rect x="5" y="7" width="18" height="9" fill="#16161C" />
      <rect x="4" y="9" width="1" height="5" fill="#2C2C36" />
      <rect x="23" y="9" width="1" height="5" fill="#2C2C36" />
      <rect x="13" y="5" width="2" height="2" fill={hornGlow ? '#FF7B54' : '#FF2A3B'} />
      <rect x="6" y="7" width="1" height="1" fill="#7E7E90" />
      <rect x="21" y="7" width="1" height="1" fill="#7E7E90" />

      {/* Recessed Obsidian Visor */}
      <rect x="7" y="8" width="14" height="7" fill="#0F0F12" />

      {/* Visor Expression Matrix */}
      {isLagged ? (
        <>
          <rect x="8" y="9" width="1" height="1" fill="#00E5FF" />
          <rect x="10" y="9" width="1" height="1" fill="#00E5FF" />
          <rect x="9" y="10" width="1" height="1" fill="#FF2A3B" />
          <rect x="8" y="11" width="1" height="1" fill="#00E5FF" />
          <rect x="10" y="11" width="1" height="1" fill="#00E5FF" />

          <rect x="17" y="9" width="1" height="1" fill="#00E5FF" />
          <rect x="19" y="9" width="1" height="1" fill="#00E5FF" />
          <rect x="18" y="10" width="1" height="1" fill="#FF2A3B" />
          <rect x="17" y="11" width="1" height="1" fill="#00E5FF" />
          <rect x="19" y="11" width="1" height="1" fill="#00E5FF" />

          <rect x="11" y="13" width="6" height="1" fill="#00E5FF" />
          <rect x="2" y="7" width="2" height="1" fill="#00E5FF" />
          <rect x="24" y="12" width="2" height="1" fill="#FFF1B8" />
        </>
      ) : isListening ? (
        <>
          <rect x="13" y="9" width="2" height="4" fill="#FF2A3B" />
          <rect x="11" y="11" width="1" height="2" fill="#FF5533" />
          <rect x="16" y="11" width="1" height="2" fill="#FF5533" />
          <rect x="12" y="13" width="4" height="1" fill="#FF7B54" />
        </>
      ) : isBounced ? (
        <>
          <rect x="9" y="10" width="1" height="1" fill="#FF2A3B" />
          <rect x="10" y="11" width="1" height="1" fill="#FF7B54" />
          <rect x="9" y="12" width="1" height="1" fill="#FF2A3B" />
          <rect x="18" y="10" width="1" height="1" fill="#FF2A3B" />
          <rect x="17" y="11" width="1" height="1" fill="#FF7B54" />
          <rect x="18" y="12" width="1" height="1" fill="#FF2A3B" />
        </>
      ) : isThrown ? (
        <>
          <rect x="9" y="9" width="3" height="3" fill="#FF2A3B" />
          <rect x="10" y="10" width="1" height="1" fill="#0F0F12" />
          <rect x="16" y="9" width="3" height="3" fill="#FF2A3B" />
          <rect x="17" y="10" width="1" height="1" fill="#0F0F12" />
          <rect x="13" y="13" width="2" height="1" fill="#FF5533" />
        </>
      ) : isSearching || isThinking || mood === 'focused' ? (
        <>
          <rect x="8" y="11" width="12" height="1" fill="#2C2C36" />
          <rect x={8 + scanOffset} y="10" width="3" height="3" fill="#FF2A3B" />
          <rect x={9 + scanOffset} y="11" width="1" height="1" fill="#FF7B54" />
        </>
      ) : isSpeaking ? (
        <>
          {[0.5, 1, 0.75, 0.9, 0.45].map((m, i) => {
            const h = Math.max(1, Math.min(5, Math.round((1 + eqPulse * 4) * m)));
            return (
              <rect
                key={i}
                x={9 + i * 2}
                y={14 - h}
                width="1"
                height={h}
                fill={i === 2 ? '#FF7B54' : '#FF2A3B'}
              />
            );
          })}
        </>
      ) : isDancing || isVictory || isDrinkingCoffee || mood === 'happy' ? (
        <>
          <rect x="9" y="10" width="1" height="1" fill="#FF7B54" />
          <rect x="10" y="9" width="1" height="1" fill="#FF7B54" />
          <rect x="11" y="10" width="1" height="1" fill="#FF7B54" />
          <rect x="16" y="10" width="1" height="1" fill="#FF7B54" />
          <rect x="17" y="9" width="1" height="1" fill="#FF7B54" />
          <rect x="18" y="10" width="1" height="1" fill="#FF7B54" />
          <rect x="11" y="12" width="1" height="1" fill="#FF5533" />
          <rect x="12" y="13" width="4" height="1" fill="#FF7B54" />
          <rect x="16" y="12" width="1" height="1" fill="#FF5533" />
        </>
      ) : mood === 'intense' || isCharging || isOverdrive ? (
        <>
          <rect x="8" y="9" width="2" height="1" fill="#FF2A3B" />
          <rect x="9" y="10" width="3" height="1" fill="#FF2A3B" />
          <rect x="10" y="11" width="2" height="1" fill="#FF7B54" />
          <rect x="18" y="9" width="2" height="1" fill="#FF2A3B" />
          <rect x="16" y="10" width="3" height="1" fill="#FF2A3B" />
          <rect x="16" y="11" width="2" height="1" fill="#FF7B54" />
          <rect x="10" y="13" width="8" height="1" fill="#FF5533" />
        </>
      ) : mood === 'chill' ? (
        <>
          <rect x="8" y="10" width="4" height="1" fill="#FF5533" />
          <rect x="9" y="11" width="2" height="1" fill="#FF7B54" opacity={0.6 + eqPulse * 0.4} />
          <rect x="16" y="10" width="4" height="1" fill="#FF5533" />
          <rect x="17" y="11" width="2" height="1" fill="#FF7B54" opacity={0.6 + eqPulse * 0.4} />
          <rect x="12" y="13" width="4" height="1" fill="#7E7E90" />
        </>
      ) : mood === 'sad' ? (
        <>
          <rect x="9" y="10" width="2" height="1" fill="#6F95C4" />
          <rect x="8" y="11" width="2" height="1" fill="#6F95C4" />
          <rect x="17" y="10" width="2" height="1" fill="#6F95C4" />
          <rect x="18" y="11" width="2" height="1" fill="#6F95C4" />
          <rect x="12" y="13" width="4" height="1" fill="#5A6C85" />
        </>
      ) : (
        <>
          {blink ? (
            <>
              <rect x="9" y="11" width="3" height="1" fill={eyeColor} />
              <rect x="16" y="11" width="3" height="1" fill={eyeColor} />
            </>
          ) : (
            <>
              <rect x="9" y="9" width="3" height="3" fill={eyeColor} />
              <rect x="10" y="9" width="1" height="1" fill="#FF7B54" />
              <rect x="16" y="9" width="3" height="3" fill={eyeColor} />
              <rect x="17" y="9" width="1" height="1" fill="#FF7B54" />
            </>
          )}
          <rect x="12" y="13" width="4" height="1" fill="#4A0E16" />
          <rect x="13" y="13" width="2" height="1" fill="#FF5533" />
        </>
      )}

      {/* Torso armor chestplate */}
      <rect x="8" y="16" width="12" height="7" fill="#23232D" />
      <rect x="10" y="17" width="8" height="5" fill="#16161C" />
      <rect x="12" y="18" width="4" height="3" fill={isLagged ? '#00E5FF' : isCharging || isOverdrive ? '#FF7B54' : '#FF2A3B'} />
      <rect x="13" y="19" width="2" height="1" fill="#E6E6EE" opacity="0.8" />
      <rect x="5" y="16" width="3" height="4" fill="#2C2C36" />
      <rect x="20" y="16" width="3" height="4" fill="#2C2C36" />
      <rect x="5" y="16" width="1" height="1" fill="#FF2A3B" />
      <rect x="22" y="16" width="1" height="1" fill="#FF2A3B" />

      {/* Dance pose arms & pixel music note */}
      {isDancing && (
        <>
          <rect
            x="2"
            y={pose === 0 || pose === 2 ? '11' : pose === 1 ? '14' : pose === 3 ? '18' : '12'}
            width="3"
            height="4"
            fill="#FF5533"
          />
          <rect
            x="23"
            y={pose === 0 || pose === 4 ? '11' : pose === 1 ? '18' : pose === 2 ? '12' : '15'}
            width="3"
            height="4"
            fill="#FF7B54"
          />
          <rect x="25" y="-1" width="2" height="4" fill="#FF2A3B" />
          <rect x="24" y="2" width="2" height="2" fill="#FFF1B8" />
        </>
      )}

      {/* Holding Steaming Coffee Cup during Coffee Break */}
      {isDrinkingCoffee && (
        <g transform={facing === 1 ? 'translate(22, 0)' : 'translate(2, 0)'}>
          <rect x="0" y={isSipping ? '13' : '16'} width="3" height="3" fill="#E6E6EE" />
          <rect x="0.5" y={isSipping ? '13' : '16'} width="2" height="1" fill="#FF5533" />
          <rect x="3" y={isSipping ? '14' : '17'} width="1" height="1" fill="#E6E6EE" />
        </g>
      )}

      {/* Crimson Energy Katana when dueling Boss Robot */}
      {hasKatana && (
        <g transform={facing === 1 ? 'translate(22, 16) rotate(18 0 0)' : 'translate(4, 16) rotate(-18 0 0)'}>
          <rect x="0" y="0" width="2" height="4" fill="#47475A" />
          <rect x="-1" y="0" width="4" height="1.5" fill="#FF7B54" />
          <rect x="0" y="-12" width="2" height="12" fill="#FF2A3B" />
          <rect x="0.5" y="-12" width="1" height="12" fill="#FFF1B8" />
        </g>
      )}

      {/* Pixel Arm Cannon during Dynamic combat */}
      {showCannon && !hasKatana && (
        <g transform={facing === 1 ? 'translate(22, 18)' : 'translate(-2, 18)'}>
          <rect x="0" y="1" width="7" height="3" fill="#2C2C36" />
          <rect x="1" y="0" width="5" height="1" fill="#47475A" />
          <rect x={facing === 1 ? '5' : '0'} y="1" width="2" height="3" fill={isCharging ? '#FF7B54' : '#FF2A3B'} />
          {isCharging && (
            <rect x={facing === 1 ? '7' : '-3'} y="0" width="3" height="5" fill="#FF5533" opacity="0.9" />
          )}
        </g>
      )}

      {/* Armored legs & crimson boots */}
      <rect x="9" y="23" width="3" height="4" fill="#2C2C36" />
      <rect x="16" y="23" width="3" height="4" fill="#2C2C36" />
      <rect x="8" y="27" width="5" height="2" fill="#16161C" />
      <rect x="15" y="27" width="5" height="2" fill="#16161C" />
      <rect x="8" y="28" width="5" height="1" fill="#FF2A3B" />
      <rect x="15" y="28" width="5" height="1" fill="#FF2A3B" />
    </svg>
  );
}

export function RobotMascot({
  isOpen,
  isPlaying,
  hasBottomPlayer,
  robotMode,
  dynamicMode = true,
  mood = 'neutral',
  danceNonce = 0,
  voiceMode,
  liveTranscript,
  silenceProgress,
  statusText,
  onTap,
  onPositionChange,
}: RobotMascotProps) {
  const effectiveMode: RobotMode = robotMode ?? (dynamicMode ? 'dynamic' : 'normal');
  const isDynamic = effectiveMode === 'dynamic';

  const [x, setX] = useState(() =>
    typeof window !== 'undefined' ? Math.max(24, window.innerWidth - 130) : 280
  );
  const [yFromFloor, setYFromFloor] = useState(40);
  const [facing, setFacing] = useState<-1 | 1>(-1);
  const [isThrown, setIsThrown] = useState(false);
  const [tempDancing, setTempDancing] = useState(false);
  const [danceStyleIdx, setDanceStyleIdx] = useState(0);
  const [blink, setBlink] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [wingFrame, setWingFrame] = useState<0 | 1>(0);
  const [scanOffset, setScanOffset] = useState(0);
  const [floatPhase, setFloatPhase] = useState(0);
  const [tiltAngle, setTiltAngle] = useState(0);
  const [squash, setSquash] = useState({ sx: 1, sy: 1 });
  const [isBouncedFace, setIsBouncedFace] = useState(false);

  // Lightning & Lag Glitch State
  const [lightningBolt, setLightningBolt] = useState<LightningBoltFX | null>(null);
  const [isLagged, setIsLagged] = useState(false);

  // Dynamic Combat, Bird, Girl Companion & Coffee Table Stage State
  const [enemy, setEnemy] = useState<ActiveEnemy | null>(null);
  const [friend, setFriend] = useState<FriendCompanionState | null>(null);
  const [coffeeTable, setCoffeeTable] = useState<CoffeeTableState | null>(null);
  const [shot, setShot] = useState<ActiveProjectile | null>(null);
  const [portals, setPortals] = useState<PortalFX[]>([]);
  const [slashes, setSlashes] = useState<SlashFX[]>([]);
  const [sparks, setSparks] = useState<Spark[]>([]);
  const [isCharging, setIsCharging] = useState(false);
  const [isVictory, setIsVictory] = useState(false);
  const [isOverdrive, setIsOverdrive] = useState(false);
  const [isBlocking, setIsBlocking] = useState(false);
  const [hasKatana, setHasKatana] = useState(false);
  const [isBirdForm, setIsBirdForm] = useState(false);
  const [hiddenInPortal, setHiddenInPortal] = useState(false);
  const [demonSipping, setDemonSipping] = useState(false);

  const isDancing = tempDancing;
  const isDrinkingCoffee = Boolean(coffeeTable);

  const xRef = useRef(x);
  const yRef = useRef(yFromFloor);
  const vxRef = useRef(0);
  const vyRef = useRef(0);
  const thrownRef = useRef(false);
  const tempDancingRef = useRef(false);
  const danceEndTimerRef = useRef<number | null>(null);
  const cruiseTargetRef = useRef<{ x: number; y: number } | null>(null);
  const cruisePauseUntilRef = useRef(Date.now() + 900);
  const squashTimerRef = useRef(0);
  const bounceFaceTimerRef = useRef(0);
  const hasBottomRef = useRef(hasBottomPlayer);
  const handledDanceNonceRef = useRef(danceNonce);
  const modeRef = useRef<RobotMode>(effectiveMode);
  const moodRef = useRef<RobotMood>(mood);

  // Dynamic stage / timeline management refs
  const activeEventRef = useRef<DynamicEventKind | null>(null);
  const eventTimersRef = useRef<number[]>([]);
  const nextEventIdxRef = useRef(0);
  const nextEventAtRef = useRef<number>(Date.now() + 4500);
  const entityIdRef = useRef(1);
  const enemyRef = useRef<ActiveEnemy | null>(null);
  const enemyTargetRef = useRef<{ x: number; y: number } | null>(null);
  const friendRef = useRef<FriendCompanionState | null>(null);
  const coffeeTableRef = useRef<CoffeeTableState | null>(null);
  const sparksRef = useRef<Spark[]>([]);
  const birdModeRef = useRef(false);
  const birdEndsAtRef = useRef(0);
  const nextBirdWaypointAtRef = useRef(0);
  const nextFriendHangoutAtRef = useRef(0);
  const explicitCommandActiveRef = useRef(false);
  const lagTimerRef = useRef<number | null>(null);
  const boltTimerRef = useRef<number | null>(null);

  xRef.current = x;
  yRef.current = yFromFloor;
  hasBottomRef.current = hasBottomPlayer;
  tempDancingRef.current = tempDancing;
  modeRef.current = effectiveMode;
  moodRef.current = mood;
  enemyRef.current = enemy;
  friendRef.current = friend;
  coffeeTableRef.current = coffeeTable;
  sparksRef.current = sparks;
  birdModeRef.current = isBirdForm;

  const getBounds = useCallback(() => {
    const w = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const h = typeof window !== 'undefined' ? window.innerHeight : 768;
    const floorOffset = getFloorOffsetPx(hasBottomRef.current);
    const minX = w >= 768 ? 256 : 12;
    const maxX = Math.max(minX + 60, w - ROBOT_WIDTH - 14);
    const maxY = Math.max(140, h - floorOffset - ROBOT_HEIGHT - 18);
    const maxCruiseY = Math.max(100, Math.min(maxY * 0.65, 310));
    const midX = minX + (maxX - minX) * 0.48;
    const midY = Math.max(58, Math.min(maxY * 0.42, 165));
    return { minX, maxX, maxY, maxCruiseY, midX, midY, floorOffset, w, h };
  }, []);

  const triggerSquash = (intensity = 1, withSound = false) => {
    const k = Math.max(0.3, Math.min(1.2, intensity));
    setSquash({ sx: 1 + 0.22 * k, sy: 1 - 0.2 * k });
    squashTimerRef.current = 0.14;
    if (withSound) {
      playBounceSound(k);
      if (k > 0.35) {
        setIsBouncedFace(true);
        bounceFaceTimerRef.current = 0.34;
      }
    }
  };

  const spawnBurst = useCallback((cx: number, cy: number, color = '#FF2A3B', count = 16) => {
    const created: Spark[] = [];
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45;
      const spd = 75 + Math.random() * 190;
      created.push({
        x: cx,
        y: cy,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0,
        maxLife: 0.4 + Math.random() * 0.3,
        color: i % 4 === 0 ? '#FFF1B8' : i % 3 === 0 ? '#FF7B54' : i % 2 === 0 ? '#FF4D8D' : color,
        size: i % 2 === 0 ? 6 : 4,
      });
    }
    setSparks((prev) => [...prev.slice(-40), ...created]);
  }, []);

  const scheduleStageTimer = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    eventTimersRef.current.push(id);
    return id;
  }, []);

  const endCoffeeTable = useCallback(() => {
    coffeeTableRef.current = null;
    setCoffeeTable(null);
    setDemonSipping(false);
    if (friendRef.current) {
      const updated: FriendCompanionState = {
        ...friendRef.current,
        activity: 'idle',
        expr: 'happy',
        sipping: false,
      };
      friendRef.current = updated;
      setFriend(updated);
    }
  }, []);

  const clearDynamicAnimation = useCallback(
    (preserveFriend = false) => {
      for (const id of eventTimersRef.current) {
        window.clearTimeout(id);
      }
      eventTimersRef.current = [];
      activeEventRef.current = null;
      explicitCommandActiveRef.current = false;
      enemyRef.current = null;
      enemyTargetRef.current = null;
      birdModeRef.current = false;
      birdEndsAtRef.current = 0;
      coffeeTableRef.current = null;
      setCoffeeTable(null);
      setDemonSipping(false);
      setEnemy(null);
      setShot(null);
      setPortals([]);
      setSlashes([]);
      setIsCharging(false);
      setIsVictory(false);
      setIsOverdrive(false);
      setIsBlocking(false);
      setHasKatana(false);
      setIsBirdForm(false);
      setHiddenInPortal(false);
      cruiseTargetRef.current = null;

      if (!preserveFriend) {
        friendRef.current = null;
        setFriend(null);
      } else if (friendRef.current) {
        const updated: FriendCompanionState = {
          ...friendRef.current,
          activity: 'idle',
          expr: 'happy',
          sipping: false,
        };
        friendRef.current = updated;
        setFriend(updated);
      }
    },
    []
  );

  const stopTempDance = useCallback(() => {
    if (danceEndTimerRef.current !== null) {
      window.clearTimeout(danceEndTimerRef.current);
      danceEndTimerRef.current = null;
    }
    setTempDancing(false);
    setTiltAngle(0);
    if (friendRef.current && friendRef.current.activity === 'dance') {
      const updated: FriendCompanionState = {
        ...friendRef.current,
        activity: 'idle',
        expr: 'happy',
      };
      friendRef.current = updated;
      setFriend(updated);
    }
  }, []);

  /** Summon the Girl Robot companion with an extended multi-second stay (26–48 seconds!) */
  const summonFriend = useCallback(
    (options?: { stayMs?: number; activity?: FriendActivity; targetX?: number; targetY?: number }) => {
      const b = getBounds();
      const stayMs = options?.stayMs ?? 26000 + Math.round(Math.random() * 22000); // 26–48 seconds!
      const stayUntil = Math.max(friendRef.current?.stayUntil ?? 0, Date.now() + stayMs);
      const arriveFromRight = xRef.current < b.midX;
      const defaultStartX = arriveFromRight ? Math.min(b.maxX, xRef.current + 120) : Math.max(b.minX, xRef.current - 110);
      const targetX =
        options?.targetX ??
        Math.max(b.minX + 12, Math.min(b.maxX - 12, xRef.current + (arriveFromRight ? 92 : -92)));
      const targetY = options?.targetY ?? Math.min(b.maxCruiseY, Math.max(12, yRef.current));

      if (!friendRef.current || !friendRef.current.active) {
        playPortalSound();
        spawnBurst(
          defaultStartX + GIRL_WIDTH / 2,
          b.h - b.floorOffset - targetY - 36,
          '#FF4D8D',
          18
        );
      }

      const nextFriend: FriendCompanionState = {
        active: true,
        x: friendRef.current?.active ? friendRef.current.x : defaultStartX,
        y: friendRef.current?.active ? friendRef.current.y : targetY,
        facing: targetX > xRef.current ? -1 : 1,
        targetX,
        targetY,
        stayUntil,
        activity: options?.activity ?? 'idle',
        expr: options?.activity === 'coffee' ? 'sip' : 'happy',
        sipping: false,
      };
      friendRef.current = nextFriend;
      setFriend(nextFriend);
      nextFriendHangoutAtRef.current = Date.now() + 5500 + Math.random() * 4500;
      return nextFriend;
    },
    [getBounds, spawnBurst]
  );

  const dismissFriend = useCallback(() => {
    const cur = friendRef.current;
    if (!cur) return;
    const b = getBounds();
    playPortalSound();
    spawnBurst(cur.x + GIRL_WIDTH / 2, b.h - b.floorOffset - cur.y - 36, '#FF4D8D', 20);
    friendRef.current = null;
    setFriend(null);
    if (coffeeTableRef.current) {
      endCoffeeTable();
    }
  }, [endCoffeeTable, getBounds, spawnBurst]);

  /** Start a 5-step choreographed dance (solo OR synced with Girl Robot!) */
  const startDanceSequence = useCallback(
    (withFriend?: boolean) => {
      if (dragRef.current.active) return;
      clearDynamicAnimation(true);
      if (danceEndTimerRef.current !== null) {
        window.clearTimeout(danceEndTimerRef.current);
        danceEndTimerRef.current = null;
      }

      const b = getBounds();
      thrownRef.current = false;
      setIsThrown(false);
      vxRef.current = 0;
      vyRef.current = 0;
      yRef.current = 0;
      setYFromFloor(0);
      setDanceStyleIdx((prev) => (prev + 1) % DANCE_STYLES_COUNT);
      setTempDancing(true);

      const shouldJoinFriend =
        typeof withFriend === 'boolean'
          ? withFriend
          : Boolean(friendRef.current?.active) || (modeRef.current === 'dynamic' && Math.random() < 0.45);

      if (shouldJoinFriend) {
        const partnerOnRight = xRef.current + ROBOT_WIDTH + 96 <= b.maxX;
        const partnerX = partnerOnRight
          ? Math.min(b.maxX, xRef.current + 92)
          : Math.max(b.minX, xRef.current - 92);
        summonFriend({
          stayMs: 28000 + Math.round(Math.random() * 14000),
          activity: 'dance',
          targetX: partnerX,
          targetY: 0,
        });
        setFacing(partnerOnRight ? 1 : -1);
      }

      danceEndTimerRef.current = window.setTimeout(() => {
        stopTempDance();
      }, DANCE_DURATION_MS);
    },
    [clearDynamicAnimation, getBounds, stopTempDance, summonFriend]
  );

  /** Start Coffee Table + Dual Coffee Break scene! */
  const startCoffeeBreak = useCallback(
    (durationMs?: number) => {
      if (dragRef.current.active) return;
      stopTempDance();
      clearDynamicAnimation(true);
      explicitCommandActiveRef.current = true;
      activeEventRef.current = 'coffee_hangout';

      const b = getBounds();
      // Center table neatly inside screen bounds so both robots fit cleanly flanking it!
      const clampedTableX = Math.max(
        b.minX + 86,
        Math.min(b.maxX - TABLE_WIDTH - 12, b.midX - TABLE_WIDTH / 2)
      );
      const breakMs = durationMs ?? 15000 + Math.round(Math.random() * 8000); // 15–23s cozy cafe break!
      const endsAt = Date.now() + breakMs;

      const demonSeatX = clampedTableX - 72;
      const girlSeatX = clampedTableX + TABLE_WIDTH - 10;

      cruiseTargetRef.current = { x: demonSeatX, y: 2 };
      setFacing(1);

      summonFriend({
        stayMs: breakMs + 14000, // She stays around even after finishing coffee!
        activity: 'coffee',
        targetX: girlSeatX,
        targetY: 2,
      });

      const tbl: CoffeeTableState = {
        x: clampedTableX,
        endsAt,
        sipPhase: 0,
      };
      coffeeTableRef.current = tbl;
      setCoffeeTable(tbl);
      playVoiceChime('wake');

      scheduleStageTimer(() => {
        if (activeEventRef.current !== 'coffee_hangout') return;
        endCoffeeTable();
        activeEventRef.current = null;
        explicitCommandActiveRef.current = false;
        nextEventAtRef.current = Date.now() + 9000 + Math.random() * 5000;
      }, breakMs);
    },
    [clearDynamicAnimation, endCoffeeTable, getBounds, scheduleStageTimer, stopTempDance, summonFriend]
  );

  /** Start Extended Variable-Duration Crimson Bird Form */
  const startBirdTransform = useCallback(
    (explicitDurationMs?: number) => {
      if (dragRef.current.active) return;
      stopTempDance();
      clearDynamicAnimation(true);
      explicitCommandActiveRef.current = Boolean(explicitDurationMs);
      activeEventRef.current = 'bird_transform';

      const b = getBounds();
      const durationMs = explicitDurationMs ?? getMoodBirdDurationMs(moodRef.current);
      birdEndsAtRef.current = Date.now() + durationMs;
      cruiseTargetRef.current = { x: b.midX, y: b.midY };

      scheduleStageTimer(() => {
        if (activeEventRef.current !== 'bird_transform') return;
        const curB = getBounds();
        playPortalSound();
        spawnBurst(
          xRef.current + ROBOT_WIDTH / 2,
          curB.h - curB.floorOffset - yRef.current - 44,
          '#FF5533',
          22
        );
        setIsBirdForm(true);
        birdModeRef.current = true;
        nextBirdWaypointAtRef.current = Date.now() + 200;
      }, 480);

      scheduleStageTimer(() => {
        if (activeEventRef.current !== 'bird_transform') return;
        const curB = getBounds();
        playPortalSound();
        spawnBurst(
          xRef.current + ROBOT_WIDTH / 2,
          curB.h - curB.floorOffset - yRef.current - 44,
          '#FF2A3B',
          20
        );
        clearDynamicAnimation(true);
        nextEventAtRef.current = Date.now() + 9000 + Math.random() * 5000;
      }, durationMs);
    },
    [clearDynamicAnimation, getBounds, scheduleStageTimer, spawnBurst, stopTempDance]
  );

  const dragRef = useRef<{
    active: boolean;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    moved: boolean;
    samples: Array<{ t: number; cx: number; cy: number }>;
  }>({
    active: false,
    startClientX: 0,
    startClientY: 0,
    originX: 0,
    originY: 0,
    moved: false,
    samples: [],
  });

  // Legacy danceNonce prop support
  useEffect(() => {
    if (danceNonce === handledDanceNonceRef.current) return;
    handledDanceNonceRef.current = danceNonce;
    startDanceSequence();
  }, [danceNonce, startDanceSequence]);

  // Fast 5-step choreography step rotation during dance (all 5 moves clearly perform!)
  useEffect(() => {
    if (!isDancing) return;
    const id = window.setInterval(() => {
      setDanceStyleIdx((prev) => {
        const next = (prev + 1) % DANCE_STYLES_COUNT;
        if (next === 3) {
          setFacing((f) => (f === 1 ? -1 : 1));
        }
        return next;
      });
    }, DANCE_STEP_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [isDancing]);

  // Coffee Break periodic mug-sip animation for both Demon Robot & Girl Robot
  useEffect(() => {
    if (!isDrinkingCoffee) return;
    const id = window.setInterval(() => {
      setDemonSipping((s) => !s);
      if (coffeeTableRef.current) {
        const nextTbl: CoffeeTableState = {
          ...coffeeTableRef.current,
          sipPhase: coffeeTableRef.current.sipPhase + 1,
        };
        coffeeTableRef.current = nextTbl;
        setCoffeeTable(nextTbl);
      }
      if (friendRef.current && friendRef.current.activity === 'coffee') {
        const updated: FriendCompanionState = {
          ...friendRef.current,
          sipping: !friendRef.current.sipping,
        };
        friendRef.current = updated;
        setFriend(updated);
      }
    }, 1650);
    return () => window.clearInterval(id);
  }, [isDrinkingCoffee]);

  // Lightning strike from Toggle -> Hits Robot -> Robot becomes Lagged
  useEffect(() => {
    const onLightning = (evt: Event) => {
      const detail = (evt as CustomEvent<RobotLightningEventDetail>).detail;
      if (!detail) return;
      const { floorOffset, h } = getBounds();
      const targetX = xRef.current + ROBOT_WIDTH / 2;
      const targetY = h - floorOffset - yRef.current - ROBOT_HEIGHT * 0.55;

      if (boltTimerRef.current !== null) window.clearTimeout(boltTimerRef.current);
      if (lagTimerRef.current !== null) window.clearTimeout(lagTimerRef.current);

      setLightningBolt({
        fromX: detail.fromX,
        fromY: detail.fromY,
        toX: targetX,
        toY: targetY,
      });
      playLightningSound();
      spawnBurst(targetX, targetY, '#00E5FF', 20);
      triggerSquash(0.75, false);

      if (detail.targetMode === 'normal') {
        clearDynamicAnimation(false);
        yRef.current = 18;
        setYFromFloor(18);
      } else {
        nextEventAtRef.current = Date.now() + 2800;
      }

      setIsLagged(true);
      boltTimerRef.current = window.setTimeout(() => {
        setLightningBolt(null);
      }, 420);

      lagTimerRef.current = window.setTimeout(() => {
        setIsLagged(false);
        lagTimerRef.current = null;
      }, 2200);
    };

    window.addEventListener(ROBOT_LIGHTNING_EVENT, onLightning);
    return () => {
      window.removeEventListener(ROBOT_LIGHTNING_EVENT, onLightning);
    };
  }, [getBounds, spawnBurst, clearDynamicAnimation]);

  // Reset stage neatly if switching to Normal mode
  useEffect(() => {
    if (effectiveMode !== 'dynamic') {
      clearDynamicAnimation(false);
      thrownRef.current = false;
      setIsThrown(false);
      yRef.current = 18;
      setYFromFloor(18);
      setTiltAngle(0);
    } else {
      nextEventAtRef.current = Date.now() + 4200;
    }
  }, [effectiveMode, clearDynamicAnimation]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      clearDynamicAnimation(false);
      if (danceEndTimerRef.current !== null) window.clearTimeout(danceEndTimerRef.current);
      if (boltTimerRef.current !== null) window.clearTimeout(boltTimerRef.current);
      if (lagTimerRef.current !== null) window.clearTimeout(lagTimerRef.current);
    };
  }, [clearDynamicAnimation]);

  // Clamp position on resize
  useEffect(() => {
    const onResize = () => {
      const { minX, maxX, maxY } = getBounds();
      setX((prev) => {
        const clamped = Math.max(minX, Math.min(maxX, prev));
        onPositionChange?.(clamped);
        return clamped;
      });
      setYFromFloor((prev) => Math.max(0, Math.min(maxY, prev)));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [getBounds, onPositionChange]);

  // Blinking + wing flap + scanning bar (respects document.hidden and prefers-reduced-motion)
  useEffect(() => {
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const shouldAnimate = () => !document.hidden && !motionQuery.matches;
    let blinkTimeoutId: number | null = null;

    const blinkTimer = window.setInterval(() => {
      if (!shouldAnimate()) return;
      setBlink(true);
      blinkTimeoutId = window.setTimeout(() => setBlink(false), 120);
    }, 3200);
    const flapTimer = window.setInterval(() => {
      if (!shouldAnimate()) return;
      setWingFrame((f) => (f === 0 ? 1 : 0));
    }, 210);
    const scanTimer = window.setInterval(() => {
      if (!shouldAnimate()) return;
      setScanOffset((s) => (s + 1) % 10);
    }, 95);
    return () => {
      window.clearInterval(blinkTimer);
      window.clearInterval(flapTimer);
      window.clearInterval(scanTimer);
      if (blinkTimeoutId !== null) window.clearTimeout(blinkTimeoutId);
    };
  }, []);

  /** Helper: If Girl Robot is present during a boss battle, she assists with a heart-plasma shot! */
  const triggerFriendBossAssist = useCallback(
    (enemyCenterX: number, enemyCenterY: number, delayMs: number) => {
      if (!friendRef.current || !friendRef.current.active) return;
      const curFriend = friendRef.current;
      const updated: FriendCompanionState = {
        ...curFriend,
        activity: 'assist_fight',
        expr: 'fight',
        facing: enemyCenterX > curFriend.x ? 1 : -1,
      };
      friendRef.current = updated;
      setFriend(updated);

      scheduleStageTimer(() => {
        const f = friendRef.current;
        if (!f || !enemyRef.current) return;
        const b = getBounds();
        const fx = f.x + GIRL_WIDTH / 2;
        const fy = b.h - b.floorOffset - f.y - 40;
        playFireballSound();
        spawnBurst(fx, fy, '#FF4D8D', 10);
        setShot({
          kind: 'heart_bolt',
          fromX: fx,
          fromY: fy,
          toX: enemyCenterX,
          toY: enemyCenterY,
          progress: 1,
          color: '#FF4D8D',
        });
        spawnBurst(enemyCenterX, enemyCenterY, '#FF4D8D', 14);
      }, delayMs);
    },
    [getBounds, scheduleStageTimer, spawnBurst]
  );

  /** Launch mid-screen boss battles, extended bird flight, Girl Robot visits, or coffee breaks! */
  const launchDynamicSpectacle = useCallback(
    (kind: DynamicEventKind, explicitTriggered = false) => {
      if (kind === 'bird_transform') {
        startBirdTransform(explicitTriggered ? 32000 : undefined);
        return;
      }
      if (kind === 'coffee_hangout') {
        startCoffeeBreak(explicitTriggered ? 18000 : undefined);
        return;
      }
      if (kind === 'girl_visit') {
        summonFriend({ stayMs: 28000 + Math.round(Math.random() * 20000) });
        nextEventAtRef.current = Date.now() + 9000;
        return;
      }
      if (kind === 'party_dance') {
        startDanceSequence(true);
        return;
      }

      stopTempDance();
      clearDynamicAnimation(true);
      activeEventRef.current = kind;
      explicitCommandActiveRef.current = explicitTriggered;

      const { minX, maxX, midX, midY } = getBounds();
      const stageLeftX = Math.max(minX + 16, midX - 115);
      const stageRightX = Math.min(maxX - 16, midX + 75);
      const eid = entityIdRef.current++;

      if (kind === 'trex_duel') {
        const fromLeft = Math.random() < 0.65;
        const startX = fromLeft ? minX - 140 : maxX + 110;
        const trexX = fromLeft ? stageLeftX - 15 : stageRightX - 25;
        const robotStandX = fromLeft ? stageRightX + 10 : stageLeftX;

        const trex: ActiveEnemy = {
          id: eid,
          kind: 'trex',
          x: startX,
          y: 0,
          facing: fromLeft ? 1 : -1,
          animFrame: 0,
          jawOpen: false,
          charging: false,
        };
        enemyRef.current = trex;
        setEnemy(trex);
        enemyTargetRef.current = { x: trexX, y: 0 };
        cruiseTargetRef.current = { x: robotStandX, y: 26 };

        scheduleStageTimer(() => {
          if (activeEventRef.current !== 'trex_duel' || !enemyRef.current) return;
          setFacing(enemyRef.current.x > xRef.current ? 1 : -1);
          enemyRef.current = { ...enemyRef.current, jawOpen: true, charging: true };
          setEnemy(enemyRef.current);
          setIsBlocking(true);
        }, 1500);

        scheduleStageTimer(() => {
          const cur = enemyRef.current;
          if (activeEventRef.current !== 'trex_duel' || !cur) return;
          const b = getBounds();
          const mouthX = cur.x + (cur.facing === 1 ? 116 : 16);
          const mouthY = b.h - b.floorOffset - cur.y - 68;
          const robX = xRef.current + ROBOT_WIDTH / 2;
          const robY = b.h - b.floorOffset - yRef.current - 44;

          playFireballSound();
          setShot({ kind: 'fireball', fromX: mouthX, fromY: mouthY, toX: robX, toY: robY, progress: 1, color: '#FF5533' });
          spawnBurst(mouthX, mouthY, '#FF7B54', 10);

          scheduleStageTimer(() => {
            setShot(null);
            spawnBurst(robX, robY, '#FF5533', 14);
            triggerSquash(0.65, false);
            cruiseTargetRef.current = { x: robotStandX, y: Math.min(b.maxCruiseY, 118) };
          }, 340);
        }, 2150);

        scheduleStageTimer(() => {
          const cur = enemyRef.current;
          if (activeEventRef.current !== 'trex_duel' || !cur) return;
          const b = getBounds();
          triggerFriendBossAssist(cur.x + 66, b.h - b.floorOffset - cur.y - 52, 200);
          setIsBlocking(false);
          setIsCharging(true);
          setIsOverdrive(true);
        }, 2850);

        scheduleStageTimer(() => {
          const cur = enemyRef.current;
          if (activeEventRef.current !== 'trex_duel' || !cur) return;
          const b = getBounds();
          const robX = xRef.current + ROBOT_WIDTH / 2;
          const robY = b.h - b.floorOffset - yRef.current - 42;
          const tx = cur.x + 66;
          const ty = b.h - b.floorOffset - cur.y - 52;

          setIsCharging(false);
          setShot({ kind: 'bolt', fromX: robX, fromY: robY, toX: tx, toY: ty, progress: 1, color: '#FF2A3B' });
          playLightningSound();
          spawnBurst(tx, ty, '#FF2A3B', 28);
          enemyRef.current = null;
          setEnemy(null);
          setIsOverdrive(false);
          setIsVictory(true);

          scheduleStageTimer(() => setShot(null), 260);
          scheduleStageTimer(() => {
            clearDynamicAnimation(true);
            nextEventAtRef.current = Date.now() + 8500 + Math.random() * 4500;
          }, 1350);
        }, 3550);
      } else if (kind === 'crow_duel') {
        const fromLeft = Math.random() < 0.5;
        const startX = fromLeft ? minX - 90 : maxX + 90;
        const crowHoverX = fromLeft ? midX - 80 : midX + 20;
        const robXTarget = fromLeft ? midX + 70 : midX - 110;

        const crow: ActiveEnemy = {
          id: eid,
          kind: 'crow',
          x: startX,
          y: midY + 18,
          facing: fromLeft ? 1 : -1,
          animFrame: 0,
        };
        enemyRef.current = crow;
        setEnemy(crow);
        enemyTargetRef.current = { x: crowHoverX, y: midY + 12 };
        cruiseTargetRef.current = { x: robXTarget, y: Math.max(40, midY - 24) };

        scheduleStageTimer(() => {
          const cur = enemyRef.current;
          if (activeEventRef.current !== 'crow_duel' || !cur) return;
          const b = getBounds();
          setFacing(cur.x > xRef.current ? 1 : -1);
          const cx = cur.x + 39;
          const cy = b.h - b.floorOffset - cur.y - 28;
          const rx = xRef.current + ROBOT_WIDTH / 2;
          const ry = b.h - b.floorOffset - yRef.current - 44;

          setShot({ kind: 'feather', fromX: cx, fromY: cy, toX: rx, toY: ry, progress: 1, color: '#FF5533' });
          spawnBurst(rx, ry, '#FF5533', 10);
          setIsCharging(true);
          triggerFriendBossAssist(cx, cy, 400);
          scheduleStageTimer(() => setShot(null), 260);
        }, 1750);

        scheduleStageTimer(() => {
          const cur = enemyRef.current;
          if (activeEventRef.current !== 'crow_duel' || !cur) return;
          const b = getBounds();
          const rx = xRef.current + ROBOT_WIDTH / 2;
          const ry = b.h - b.floorOffset - yRef.current - 44;
          const cx = cur.x + 39;
          const cy = b.h - b.floorOffset - cur.y - 28;

          setIsCharging(false);
          setShot({ kind: 'arc', fromX: rx, fromY: ry, toX: cx, toY: cy, progress: 1, color: '#FF2A3B' });
          playSlashSound();
          spawnBurst(cx, cy, '#FF2A3B', 22);
          enemyRef.current = null;
          setEnemy(null);
          setIsVictory(true);

          scheduleStageTimer(() => setShot(null), 240);
          scheduleStageTimer(() => {
            clearDynamicAnimation(true);
            nextEventAtRef.current = Date.now() + 8000 + Math.random() * 4500;
          }, 1250);
        }, 2750);
      } else if (kind === 'boss_katana_portal') {
        const startX = minX - 130;
        const bossMidX = Math.max(minX + 64, midX - 95);
        const robFrontX = Math.min(maxX - 20, midX + 55);
        const behindBossX = Math.max(minX + 8, bossMidX - 102);

        const boss: ActiveEnemy = {
          id: eid,
          kind: 'boss_robot',
          x: startX,
          y: 0,
          facing: 1,
          animFrame: 0,
          swingingKatana: false,
          hitFlash: false,
        };
        enemyRef.current = boss;
        setEnemy(boss);
        enemyTargetRef.current = { x: bossMidX, y: 0 };
        cruiseTargetRef.current = { x: robFrontX, y: 6 };
        setHasKatana(true);

        scheduleStageTimer(() => {
          if (activeEventRef.current !== 'boss_katana_portal' || !enemyRef.current) return;
          const b = getBounds();
          setFacing(-1);
          cruiseTargetRef.current = { x: bossMidX + 88, y: 8 };
          enemyRef.current = { ...enemyRef.current, swingingKatana: true };
          setEnemy(enemyRef.current);

          const clashX = bossMidX + 95;
          const clashY = b.h - b.floorOffset - 62;
          playSlashSound();
          setSlashes([{ id: entityIdRef.current++, x: clashX - 28, y: clashY - 28, angle: -35, size: 78, color: '#FF5533' }]);
          spawnBurst(clashX, clashY, '#FFF1B8', 18);
          triggerFriendBossAssist(bossMidX + 56, clashY, 500);
        }, 1400);

        scheduleStageTimer(() => {
          if (activeEventRef.current !== 'boss_katana_portal' || !enemyRef.current) return;
          const b = getBounds();
          const portal1X = xRef.current + 12;
          enemyRef.current = { ...enemyRef.current, swingingKatana: false };
          setEnemy(enemyRef.current);
          setSlashes([]);
          playPortalSound();
          setPortals([{ id: entityIdRef.current++, x: portal1X, bottomY: 10, color: '#FF2A3B', scale: 1 }]);
          spawnBurst(portal1X + 32, b.h - b.floorOffset - 50, '#FF2A3B', 14);
        }, 2350);

        scheduleStageTimer(() => {
          if (activeEventRef.current !== 'boss_katana_portal' || !enemyRef.current) return;
          const b = getBounds();
          setHiddenInPortal(true);
          enemyRef.current = { ...enemyRef.current, swingingKatana: true };
          setEnemy(enemyRef.current);
          const emptyX = bossMidX + 96;
          const emptyY = b.h - b.floorOffset - 58;
          playSlashSound();
          setSlashes([{ id: entityIdRef.current++, x: emptyX - 24, y: emptyY - 24, angle: 40, size: 72, color: '#FF7B54' }]);

          scheduleStageTimer(() => {
            if (activeEventRef.current !== 'boss_katana_portal') return;
            playPortalSound();
            setPortals([{ id: entityIdRef.current++, x: behindBossX + 8, bottomY: 10, color: '#FF2A3B', scale: 1.1 }]);
            xRef.current = behindBossX;
            setX(behindBossX);
            yRef.current = 10;
            setYFromFloor(10);
            setFacing(1);
            cruiseTargetRef.current = { x: behindBossX, y: 10 };
          }, 450);
        }, 2950);

        scheduleStageTimer(() => {
          const cur = enemyRef.current;
          if (activeEventRef.current !== 'boss_katana_portal' || !cur) return;
          const b = getBounds();
          setHiddenInPortal(false);
          setIsOverdrive(true);
          enemyRef.current = { ...cur, hitFlash: true };
          setEnemy(enemyRef.current);

          const strikeX = cur.x + 56;
          const strikeY = b.h - b.floorOffset - 68;
          playSlashSound();
          setSlashes([
            { id: entityIdRef.current++, x: strikeX - 42, y: strikeY - 42, angle: -42, size: 96, color: '#FF2A3B' },
            { id: entityIdRef.current++, x: strikeX - 42, y: strikeY - 42, angle: 42, size: 96, color: '#FFF1B8' },
          ]);
          spawnBurst(strikeX, strikeY, '#FF2A3B', 30);

          scheduleStageTimer(() => {
            if (activeEventRef.current !== 'boss_katana_portal') return;
            setPortals([]);
            setSlashes([]);
            enemyRef.current = null;
            setEnemy(null);
            setIsOverdrive(false);
            setHasKatana(false);
            setIsVictory(true);
            playLightningSound();
          }, 520);

          scheduleStageTimer(() => {
            clearDynamicAnimation(true);
            nextEventAtRef.current = Date.now() + 9000 + Math.random() * 4500;
          }, 1850);
        }, 3950);
      } else {
        // elephant_overdrive
        const fromRight = Math.random() < 0.5;
        const startX = fromRight ? maxX + 120 : minX - 140;
        const eleX = fromRight ? stageRightX - 30 : stageLeftX - 10;
        const robStandX = fromRight ? stageLeftX : stageRightX + 15;

        const elephant: ActiveEnemy = {
          id: eid,
          kind: 'elephant',
          x: startX,
          y: 0,
          facing: fromRight ? -1 : 1,
          animFrame: 0,
          charging: false,
        };
        enemyRef.current = elephant;
        setEnemy(elephant);
        enemyTargetRef.current = { x: eleX, y: 0 };
        cruiseTargetRef.current = { x: robStandX, y: 36 };

        scheduleStageTimer(() => {
          if (activeEventRef.current !== 'elephant_overdrive' || !enemyRef.current) return;
          setFacing(enemyRef.current.x > xRef.current ? 1 : -1);
          enemyRef.current = { ...enemyRef.current, charging: true };
          setEnemy(enemyRef.current);
          setIsBlocking(true);
        }, 1550);

        scheduleStageTimer(() => {
          const cur = enemyRef.current;
          if (activeEventRef.current !== 'elephant_overdrive' || !cur) return;
          const b = getBounds();
          const trunkX = cur.x + (cur.facing === 1 ? 118 : 14);
          const trunkY = b.h - b.floorOffset - cur.y - 72;
          const robX = xRef.current + ROBOT_WIDTH / 2;
          const robY = b.h - b.floorOffset - yRef.current - 44;

          playFireballSound();
          setShot({ kind: 'shockring', fromX: trunkX, fromY: trunkY, toX: robX, toY: robY, progress: 1, color: '#FF7B54' });
          spawnBurst(robX, robY, '#FF7B54', 12);
          triggerFriendBossAssist(cur.x + 66, b.h - b.floorOffset - cur.y - 50, 420);

          scheduleStageTimer(() => {
            setShot(null);
            setIsBlocking(false);
            setIsOverdrive(true);
            setIsCharging(true);
            cruiseTargetRef.current = { x: robStandX, y: Math.min(b.maxCruiseY, 128) };
          }, 340);
        }, 2150);

        scheduleStageTimer(() => {
          const cur = enemyRef.current;
          if (activeEventRef.current !== 'elephant_overdrive' || !cur) return;
          const b = getBounds();
          const robX = xRef.current + ROBOT_WIDTH / 2;
          const robY = b.h - b.floorOffset - yRef.current - 44;
          const ex = cur.x + 66;
          const ey = b.h - b.floorOffset - cur.y - 50;

          setIsCharging(false);
          setShot({ kind: 'arc', fromX: robX, fromY: robY, toX: ex, toY: ey, progress: 1, color: '#FF2A3B' });
          playLightningSound();
          spawnBurst(ex, ey, '#FF2A3B', 28);
          enemyRef.current = null;
          setEnemy(null);
          setIsOverdrive(false);
          setIsVictory(true);

          scheduleStageTimer(() => setShot(null), 260);
          scheduleStageTimer(() => {
            clearDynamicAnimation(true);
            nextEventAtRef.current = Date.now() + 9000 + Math.random() * 4500;
          }, 1350);
        }, 3450);
      }
    },
    [
      clearDynamicAnimation,
      getBounds,
      scheduleStageTimer,
      spawnBurst,
      startBirdTransform,
      startCoffeeBreak,
      startDanceSequence,
      stopTempDance,
      summonFriend,
      triggerFriendBossAssist,
    ]
  );

  // Listen for AI Assistant & Voice Companion Commands (dance, girl robot, coffee table, bird, boss fights)
  useEffect(() => {
    const onCommand = (evt: Event) => {
      const detail = (evt as CustomEvent<RobotCommandEventDetail>).detail;
      if (!detail) return;
      const action: RobotCompanionCommand = detail.action;

      switch (action) {
        case 'dance':
          startDanceSequence(detail.withFriend);
          break;
        case 'dual_dance':
          startDanceSequence(true);
          break;
        case 'call_friend':
          summonFriend({ stayMs: detail.durationMs ?? 34000 });
          break;
        case 'coffee_break':
          launchDynamicSpectacle('coffee_hangout', true);
          break;
        case 'transform_bird':
          launchDynamicSpectacle('bird_transform', true);
          break;
        case 'normal_form': {
          const b = getBounds();
          playPortalSound();
          spawnBurst(xRef.current + ROBOT_WIDTH / 2, b.h - b.floorOffset - yRef.current - 44, '#FF2A3B', 18);
          stopTempDance();
          clearDynamicAnimation(true);
          break;
        }
        case 'dismiss_friend':
          dismissFriend();
          break;
        case 'fight_trex':
          launchDynamicSpectacle('trex_duel', true);
          break;
        case 'fight_boss':
          launchDynamicSpectacle('boss_katana_portal', true);
          break;
        case 'fight_crow':
          launchDynamicSpectacle('crow_duel', true);
          break;
        case 'fight_elephant':
          launchDynamicSpectacle('elephant_overdrive', true);
          break;
      }
    };

    window.addEventListener(ROBOT_COMMAND_EVENT, onCommand);
    return () => window.removeEventListener(ROBOT_COMMAND_EVENT, onCommand);
  }, [clearDynamicAnimation, dismissFriend, getBounds, launchDynamicSpectacle, spawnBurst, startDanceSequence, stopTempDance, summonFriend]);

  // Scheduler for Dynamic Mode events + Girl Robot random hangouts (NOTE: never pauses music!)
  useEffect(() => {
    if (!isDynamic) return;
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) return;

    const EVENT_ROTATION: DynamicEventKind[] = [
      'girl_visit',
      'trex_duel',
      'coffee_hangout',
      'bird_transform',
      'boss_katana_portal',
      'party_dance',
      'crow_duel',
      'elephant_overdrive',
    ];

    const scheduler = window.setInterval(() => {
      if (
        modeRef.current !== 'dynamic' ||
        isOpen ||
        dragging ||
        thrownRef.current ||
        tempDancingRef.current ||
        activeEventRef.current !== null ||
        isLagged
      ) {
        return;
      }

      const now = Date.now();

      // While Girl Robot is visiting, occasionally do cozy activities together before next boss!
      if (friendRef.current && friendRef.current.active && now > nextFriendHangoutAtRef.current) {
        if (now < friendRef.current.stayUntil - 6000) {
          const roll = Math.random();
          if (roll < 0.36) {
            startCoffeeBreak();
            return;
          }
          if (roll < 0.68) {
            startDanceSequence(true);
            return;
          }
        }
        nextFriendHangoutAtRef.current = now + 7000;
      }

      if (now < nextEventAtRef.current) return;

      const idx = nextEventIdxRef.current % EVENT_ROTATION.length;
      nextEventIdxRef.current += 1;
      const picked = EVENT_ROTATION[idx];
      // Skip girl_visit if she is already visiting
      if (picked === 'girl_visit' && friendRef.current?.active) {
        const alt = EVENT_ROTATION[(idx + 1) % EVENT_ROTATION.length];
        launchDynamicSpectacle(alt, false);
      } else {
        launchDynamicSpectacle(picked, false);
      }
    }, 650);

    return () => window.clearInterval(scheduler);
  }, [isDynamic, isOpen, dragging, isLagged, launchDynamicSpectacle, startCoffeeBreak, startDanceSequence]);

  // Unified Physics Loop: throwable gravity/bounces, smooth enemy glide, Girl Robot AI, bird roaming & sparks
  useEffect(() => {
    let rafId = 0;
    let last = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const wallTime = Date.now();

      setFloatPhase((p) => p + dt * (isPlaying ? 3.2 : 2.1));

      if (squashTimerRef.current > 0) {
        squashTimerRef.current = Math.max(0, squashTimerRef.current - dt);
        if (squashTimerRef.current === 0) setSquash({ sx: 1, sy: 1 });
      }
      if (bounceFaceTimerRef.current > 0) {
        bounceFaceTimerRef.current = Math.max(0, bounceFaceTimerRef.current - dt);
        if (bounceFaceTimerRef.current === 0) setIsBouncedFace(false);
      }

      const b = getBounds();

      // Advance active enemy smoothly
      if (enemyRef.current) {
        const cur = enemyRef.current;
        const target = enemyTargetRef.current;
        let nextX = cur.x;
        let nextY = cur.y;
        const speed = cur.kind === 'crow' ? 210 : cur.kind === 'boss_robot' ? 165 : 145;
        if (target) {
          const dx = target.x - cur.x;
          const dy = target.y - cur.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 4) {
            const move = Math.min(dist, speed * dt);
            nextX += (dx / dist) * move;
            nextY += (dy / dist) * move;
          } else {
            nextX = target.x;
            nextY = target.y;
          }
        }
        const updated: ActiveEnemy = {
          ...cur,
          x: nextX,
          y: nextY,
          animFrame: cur.animFrame + dt * (cur.kind === 'crow' ? 11 : 7),
        };
        enemyRef.current = updated;
        setEnemy(updated);
      }

      // Advance Girl Robot Companion (extended stay + chilling + coffee + dance + exit)
      if (friendRef.current && friendRef.current.active) {
        const f = friendRef.current;
        // Check if Girl Robot stay duration is complete (and not busy)
        if (
          wallTime > f.stayUntil &&
          f.activity === 'idle' &&
          activeEventRef.current === null &&
          !tempDancingRef.current
        ) {
          playPortalSound();
          spawnBurst(f.x + GIRL_WIDTH / 2, b.h - b.floorOffset - f.y - 36, '#FF4D8D', 20);
          friendRef.current = null;
          setFriend(null);
        } else {
          let nx = f.x;
          let ny = f.y;
          let nTargetX = f.targetX;
          let nTargetY = f.targetY;
          let nFacing = f.facing;

          if (f.activity === 'idle') {
            // Follow near Demon Robot casually
            if (nTargetX === null || Math.random() < 0.008) {
              const offset = Math.random() < 0.5 ? -84 : 84;
              nTargetX = Math.max(b.minX, Math.min(b.maxX - 10, xRef.current + offset));
              nTargetY = Math.max(8, Math.min(b.maxCruiseY * 0.75, yRef.current + (Math.random() - 0.5) * 40));
            }
          }

          if (nTargetX !== null && nTargetY !== null) {
            const dx = nTargetX - nx;
            const dy = nTargetY - ny;
            const dist = Math.hypot(dx, dy);
            const fSpeed = f.activity === 'coffee' || f.activity === 'dance' ? 175 : 72;
            if (dist > 3) {
              const step = Math.min(dist, fSpeed * dt);
              nx += (dx / dist) * step;
              ny += (dy / dist) * step;
              if (Math.abs(dx) > 4) nFacing = dx > 0 ? 1 : -1;
            } else {
              nx = nTargetX;
              ny = nTargetY;
              if (f.activity === 'coffee') {
                nFacing = -1; // Face Demon Robot across the table
              } else if (f.activity === 'dance') {
                nFacing = xRef.current > nx ? 1 : -1;
              } else {
                nFacing = xRef.current > nx ? 1 : -1;
              }
            }
          }

          const updatedFriend: FriendCompanionState = {
            ...f,
            x: Math.max(b.minX, Math.min(b.maxX, nx)),
            y: Math.max(0, Math.min(b.maxCruiseY, ny)),
            targetX: nTargetX,
            targetY: nTargetY,
            facing: nFacing,
          };
          friendRef.current = updatedFriend;
          setFriend(updatedFriend);
        }
      }

      // Extended Bird Transformation continuous soaring waypoints + trailing ember sparks
      if (birdModeRef.current) {
        if (wallTime > nextBirdWaypointAtRef.current) {
          nextBirdWaypointAtRef.current = wallTime + 2100 + Math.random() * 1100;
          const spanX = b.maxX - b.minX;
          const goLeft = xRef.current > b.minX + spanX * 0.5;
          cruiseTargetRef.current = {
            x: goLeft ? b.minX + 24 + Math.random() * (spanX * 0.35) : b.maxX - 24 - Math.random() * (spanX * 0.35),
            y: Math.max(60, Math.min(b.maxCruiseY - 12, 85 + Math.random() * (b.maxCruiseY - 85))),
          };
        }
        if (Math.random() < 0.35) {
          setSparks((prev) => [
            ...prev.slice(-36),
            {
              x: xRef.current + ROBOT_WIDTH / 2 + (Math.random() - 0.5) * 18,
              y: b.h - b.floorOffset - yRef.current - 32 + (Math.random() - 0.5) * 12,
              vx: (Math.random() - 0.5) * 40,
              vy: 20 + Math.random() * 40,
              life: 0,
              maxLife: 0.35,
              color: Math.random() < 0.5 ? '#FF5533' : '#FF7B54',
              size: 4,
            },
          ]);
        }
      }

      // Advance particle sparks
      if (sparksRef.current.length > 0) {
        const nextSparks: Spark[] = [];
        for (const sp of sparksRef.current) {
          const life = sp.life + dt;
          if (life >= sp.maxLife) continue;
          nextSparks.push({
            ...sp,
            x: sp.x + sp.vx * dt,
            y: sp.y + sp.vy * dt,
            vy: sp.vy + 220 * dt,
            life,
          });
        }
        sparksRef.current = nextSparks;
        setSparks(nextSparks);
      }

      if (dragRef.current.active) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      // Thrown ballistic physics
      if (thrownRef.current) {
        let nx = xRef.current;
        let ny = yRef.current;
        let nvx = vxRef.current;
        let nvy = vyRef.current;

        nvy -= GRAVITY * dt;
        nx += nvx * dt;
        ny += nvy * dt;
        nvx *= Math.pow(0.96, dt * 60);

        if (nx <= b.minX) {
          nx = b.minX;
          nvx = Math.abs(nvx) * WALL_BOUNCE;
          triggerSquash(Math.min(1.0, Math.abs(nvx) / 420), Math.abs(nvx) > 75);
        } else if (nx >= b.maxX) {
          nx = b.maxX;
          nvx = -Math.abs(nvx) * WALL_BOUNCE;
          triggerSquash(Math.min(1.0, Math.abs(nvx) / 420), Math.abs(nvx) > 75);
        }
        if (ny >= b.maxY) {
          ny = b.maxY;
          nvy = -Math.abs(nvy) * 0.54;
          triggerSquash(Math.min(0.95, Math.abs(nvy) / 580), Math.abs(nvy) > 80);
        }
        if (ny <= 0) {
          ny = 0;
          const impactSpeed = Math.abs(nvy);
          if (impactSpeed > 135) {
            nvy = impactSpeed * FLOOR_BOUNCE;
            nvx *= FLOOR_FRICTION;
            triggerSquash(Math.min(1.2, impactSpeed / 620), true);
          } else {
            nvy = 0;
            nvx = 0;
            thrownRef.current = false;
            setIsThrown(false);
            if (impactSpeed > 55) triggerSquash(0.55, true);
            cruiseTargetRef.current = null;
            cruisePauseUntilRef.current = Date.now() + 1200;
          }
        }

        xRef.current = nx;
        yRef.current = ny;
        vxRef.current = nvx;
        vyRef.current = nvy;
        setX(nx);
        setYFromFloor(ny);
        onPositionChange?.(nx);
        if (Math.abs(nvx) > 16) setFacing(nvx > 0 ? 1 : -1);
        setTiltAngle(Math.max(-22, Math.min(22, nvx * 0.03)));
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      // Autonomous cruising & explicit AI-triggered stage gliding
      const hasStageTarget =
        (activeEventRef.current !== null || explicitCommandActiveRef.current) &&
        cruiseTargetRef.current !== null;
      const hasActiveChoreography =
        hasStageTarget ||
        birdModeRef.current ||
        Boolean(coffeeTableRef.current);

      const holdInPlace =
        (modeRef.current !== 'dynamic' && !hasActiveChoreography) ||
        tempDancingRef.current ||
        (isOpen && !hasActiveChoreography);

      if (!holdInPlace) {
        if (cruiseTargetRef.current === null) {
          if (coffeeTableRef.current) {
            setFacing(1);
            setTiltAngle(0);
          } else if (wallTime > cruisePauseUntilRef.current) {
            const spanX = b.maxX - b.minX;
            const spanY = Math.max(45, b.maxCruiseY - 24);
            const pickX = b.minX + Math.random() * spanX;
            cruiseTargetRef.current = {
              x:
                Math.abs(pickX - xRef.current) < 60
                  ? xRef.current > b.minX + spanX / 2
                    ? b.minX + 36
                    : b.maxX - 36
                  : pickX,
              y: 26 + Math.random() * spanY,
            };
          } else {
            setTiltAngle((prev) => prev * 0.88);
          }
        } else {
          const dx = cruiseTargetRef.current.x - xRef.current;
          const dy = cruiseTargetRef.current.y - yRef.current;
          const dist = Math.hypot(dx, dy);
          const cruiseSpeed = birdModeRef.current
            ? 195
            : coffeeTableRef.current
            ? 165
            : activeEventRef.current !== null
            ? 185
            : isPlaying
            ? 56
            : 40;
          if (dist <= cruiseSpeed * dt + 3) {
            xRef.current = cruiseTargetRef.current.x;
            yRef.current = cruiseTargetRef.current.y;
            setX(xRef.current);
            setYFromFloor(yRef.current);
            onPositionChange?.(xRef.current);
            cruiseTargetRef.current = null;
            cruisePauseUntilRef.current = wallTime + 1400 + Math.random() * 2200;
            setTiltAngle(0);
            if (coffeeTableRef.current) setFacing(1);
          } else {
            const nx = Math.max(b.minX, Math.min(b.maxX, xRef.current + (dx / dist) * cruiseSpeed * dt));
            const ny = Math.max(2, Math.min(b.maxCruiseY, yRef.current + (dy / dist) * cruiseSpeed * dt));
            xRef.current = nx;
            yRef.current = ny;
            setX(nx);
            setYFromFloor(ny);
            onPositionChange?.(nx);
            if (Math.abs(dx) > 4) setFacing(dx > 0 ? 1 : -1);
            setTiltAngle(Math.max(-14, Math.min(14, (dx / dist) * 10)));
          }
        }
      } else {
        setTiltAngle((prev) => (Math.abs(prev) < 0.2 ? 0 : prev * 0.85));
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [getBounds, isOpen, isPlaying, onPositionChange, spawnBurst]);

  // Touching / Grabbing / Throwing the robot IMMEDIATELY cancels any active animation!
  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (tempDancingRef.current) stopTempDance();
    if (activeEventRef.current !== null || isLagged || coffeeTableRef.current || birdModeRef.current) {
      clearDynamicAnimation(true);
      setIsLagged(false);
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    const now = performance.now();
    dragRef.current = {
      active: true,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: xRef.current,
      originY: yRef.current,
      moved: false,
      samples: [{ t: now, cx: e.clientX, cy: e.clientY }],
    };
    vxRef.current = 0;
    vyRef.current = 0;
    thrownRef.current = false;
    setIsThrown(false);
    setDragging(true);
    setTiltAngle(0);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startClientX;
    const dy = e.clientY - dragRef.current.startClientY;
    if (!dragRef.current.moved) {
      if (Math.hypot(dx, dy) <= 12) return;
      dragRef.current.moved = true;
    }

    const { minX, maxX, maxY } = getBounds();
    const nextX = Math.max(minX, Math.min(maxX, dragRef.current.originX + dx));
    const nextY = Math.max(0, Math.min(maxY, dragRef.current.originY - dy));

    const now = performance.now();
    const samples = dragRef.current.samples;
    samples.push({ t: now, cx: e.clientX, cy: e.clientY });
    while (samples.length > 8 && now - samples[0].t > 130) samples.shift();

    if (Math.abs(dx) > 4) setFacing(dx >= 0 ? 1 : -1);
    xRef.current = nextX;
    yRef.current = nextY;
    setX(nextX);
    setYFromFloor(nextY);
    onPositionChange?.(nextX);

    if (samples.length >= 2) {
      const prev = samples[samples.length - 2];
      const dtS = Math.max(0.01, (now - prev.t) / 1000);
      setTiltAngle(Math.max(-22, Math.min(22, -((e.clientX - prev.cx) / dtS) * 0.018)));
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current.active) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    const wasMoved = dragRef.current.moved;
    const samples = dragRef.current.samples;
    dragRef.current.active = false;
    setDragging(false);

    if (!wasMoved) {
      setTiltAngle(0);
      onTap();
      return;
    }

    let launchVx = 0;
    let launchVy = 0;
    if (samples.length >= 2) {
      const first = samples[0];
      const lastSample = samples[samples.length - 1];
      const dtS = (lastSample.t - first.t) / 1000;
      if (dtS > 0.012) {
        launchVx = (lastSample.cx - first.cx) / dtS;
        launchVy = -(lastSample.cy - first.cy) / dtS;
      }
    }

    vxRef.current = Math.max(-1350, Math.min(1350, launchVx));
    vyRef.current = Math.max(-950, Math.min(1550, launchVy));

    if (Math.hypot(vxRef.current, vyRef.current) > 140) {
      thrownRef.current = true;
      setIsThrown(true);
      if (vyRef.current > 210) playThrowSound();
    } else {
      thrownRef.current = false;
      setIsThrown(false);
    }
    cruiseTargetRef.current = null;
    cruisePauseUntilRef.current = Date.now() + 2000;
    nextEventAtRef.current = Date.now() + 5500;
  };

  const isListening = voiceMode === 'listening';
  const isThinking = voiceMode === 'thinking';
  const isSearching = voiceMode === 'searching';
  const eqPulse = isPlaying || voiceMode === 'speaking' || isDancing ? Math.abs(Math.sin(floatPhase * 2.1)) : 0;

  const floorOffset = getFloorOffsetPx(hasBottomPlayer);
  const shadowScale = Math.max(0.3, 1 - yFromFloor / 400);
  const shadowOpacity = Math.max(0.14, 0.72 - yFromFloor / 440);

  const winW = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const nearRightHalf = x + ROBOT_WIDTH / 2 > winW / 2;
  const statusBubbleMaxW = nearRightHalf
    ? Math.max(150, Math.min(230, x + ROBOT_WIDTH - 12))
    : Math.max(150, Math.min(230, winW - 12 - x));
  const listenBubbleW = Math.min(260, Math.max(200, winW - 24));
  const listenOffsetLeft =
    Math.max(12, Math.min(winW - 12 - listenBubbleW, x + ROBOT_WIDTH / 2 - listenBubbleW / 2)) - x;
  const nearTopEdge =
    typeof window !== 'undefined' &&
    floorOffset + yFromFloor + ROBOT_HEIGHT > window.innerHeight - 150;

  const lightningPath = useMemo(() => {
    if (!lightningBolt) return '';
    const steps = 9;
    const pts: string[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const px = lightningBolt.fromX + (lightningBolt.toX - lightningBolt.fromX) * t;
      const py = lightningBolt.fromY + (lightningBolt.toY - lightningBolt.fromY) * t;
      const jagX = i === 0 || i === steps ? 0 : (i % 2 === 0 ? -24 : 26) * Math.sin(t * Math.PI);
      pts.push(`${Math.round(px + jagX)},${Math.round(py)}`);
    }
    return pts.join(' ');
  }, [lightningBolt]);

  const arcPoints = useMemo(() => {
    if (!shot || shot.kind !== 'arc') return '';
    const steps = 7;
    const pts: string[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const px = shot.fromX + (shot.toX - shot.fromX) * t;
      const py = shot.fromY + (shot.toY - shot.fromY) * t;
      const jitter = i === 0 || i === steps ? 0 : i % 2 === 0 ? -12 : 12;
      pts.push(`${Math.round(px + jitter * 0.4)},${Math.round(py + jitter)}`);
    }
    return pts.join(' ');
  }, [shot]);

  const danceClass = isLagged
    ? 'animate-demon-lag'
    : isDancing
    ? `demon-dance-${danceStyleIdx}`
    : isDrinkingCoffee
    ? 'animate-cozy-sip'
    : !dragging && !isThrown
    ? 'animate-demon-bob'
    : '';

  const friendDanceClass =
    friend && friend.activity === 'dance'
      ? `demon-dance-${danceStyleIdx}`
      : friend && friend.activity === 'coffee'
      ? 'animate-cozy-sip'
      : 'animate-demon-bob';

  return (
    <>
      {/* StageFX Layer: Combat, Portals, Coffee Table, Girl Robot Companion, Lightning & Sparks */}
      {(enemy || coffeeTable || (friend && friend.active) || shot || portals.length > 0 || slashes.length > 0 || sparks.length > 0 || lightningBolt) && (
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[39] overflow-hidden">
          {/* Pixel Coffee Table Scene */}
          {coffeeTable && (
            <div
              style={{
                left: `${Math.round(coffeeTable.x)}px`,
                bottom: `${floorOffset}px`,
              }}
              className="absolute"
            >
              <PixelCoffeeTableSprite sipPhase={coffeeTable.sipPhase} />
            </div>
          )}

          {/* Girl Robot Companion Sprite */}
          {friend && friend.active && (
            <div
              style={{
                left: `${Math.round(friend.x)}px`,
                bottom: `${floorOffset + Math.round(friend.y)}px`,
                width: `${GIRL_WIDTH}px`,
              }}
              className="absolute flex flex-col items-center"
            >
              <div className={friendDanceClass}>
                <PixelGirlRobotSprite
                  expr={friend.expr}
                  isDancing={friend.activity === 'dance' || isDancing}
                  danceStep={danceStyleIdx}
                  wingFrame={wingFrame}
                  blink={blink}
                  facing={friend.facing}
                  isDrinkingCoffee={friend.activity === 'coffee'}
                  isSipping={friend.sipping}
                  isAssistFight={friend.activity === 'assist_fight'}
                />
              </div>
              <div className="mx-auto mt-0.5 h-2 w-12 bg-black/55 blur-sm" />
            </div>
          )}

          {/* Pixel Portals */}
          {portals.map((p) => (
            <div
              key={p.id}
              style={{
                left: `${Math.round(p.x)}px`,
                bottom: `${floorOffset + Math.round(p.bottomY)}px`,
              }}
              className="absolute flex h-24 w-16 items-center justify-center"
            >
              <div className="animate-portal-spin h-20 w-12 border-4 border-[#FF2A3B] bg-[#4A0E16]/80 shadow-[0_0_28px_rgba(255,42,59,0.85)]" />
              <div className="absolute h-12 w-6 border-2 border-[#FF7B54] bg-[#0F0F12]/90" />
            </div>
          ))}

          {/* Active Boss / Creature Sprite */}
          {enemy && (
            <div
              style={{
                left: `${Math.round(enemy.x)}px`,
                bottom: `${floorOffset + Math.round(enemy.y)}px`,
                transform: `scaleX(${enemy.facing})`,
              }}
              className="absolute"
            >
              {enemy.kind === 'crow' ? (
                <PixelCrowSprite flap={Math.sin(enemy.animFrame) > 0} />
              ) : enemy.kind === 'trex' ? (
                <PixelTRexSprite
                  step={Math.sin(enemy.animFrame) > 0}
                  jawOpen={enemy.jawOpen}
                  charging={enemy.charging}
                />
              ) : enemy.kind === 'boss_robot' ? (
                <PixelBossRobotSprite
                  swinging={enemy.swingingKatana}
                  hitFlash={enemy.hitFlash}
                />
              ) : (
                <PixelElephantSprite
                  step={Math.sin(enemy.animFrame) > 0}
                  charging={enemy.charging}
                />
              )}
            </div>
          )}

          {/* Katana Slashes */}
          {slashes.map((sl) => (
            <svg
              key={sl.id}
              style={{
                left: `${Math.round(sl.x)}px`,
                top: `${Math.round(sl.y)}px`,
                transform: `rotate(${sl.angle}deg)`,
              }}
              width={sl.size}
              height={sl.size}
              viewBox="0 0 24 24"
              className="pixelated absolute"
              shapeRendering="crispEdges"
            >
              <polygon points="2,20 20,2 22,4 5,22" fill={sl.color} />
              <polygon points="5,18 19,4 20,5 7,20" fill="#FFF1B8" />
            </svg>
          ))}

          {/* Projectiles: Lightning, Fireball, Heart Bolt, Shockring, Electric Arc */}
          {(shot || lightningBolt) && (
            <svg className="pixelated fixed inset-0 h-full w-full" shapeRendering="crispEdges">
              {lightningBolt && (
                <>
                  <polyline
                    points={lightningPath}
                    fill="none"
                    stroke="#00E5FF"
                    strokeWidth="9"
                    opacity="0.55"
                  />
                  <polyline
                    points={lightningPath}
                    fill="none"
                    stroke="#FFF1B8"
                    strokeWidth="3.5"
                  />
                </>
              )}

              {shot && shot.kind === 'fireball' && (
                <g>
                  <line x1={shot.fromX} y1={shot.fromY} x2={shot.toX} y2={shot.toY} stroke="#FF5533" strokeWidth="12" opacity="0.55" />
                  <line x1={shot.fromX} y1={shot.fromY} x2={shot.toX} y2={shot.toY} stroke="#FFF1B8" strokeWidth="4" />
                  <rect x={(shot.fromX + shot.toX) / 2 - 14} y={(shot.fromY + shot.toY) / 2 - 14} width="28" height="28" fill="#FF2A3B" />
                  <rect x={(shot.fromX + shot.toX) / 2 - 9} y={(shot.fromY + shot.toY) / 2 - 9} width="18" height="18" fill="#FF7B54" />
                  <rect x={(shot.fromX + shot.toX) / 2 - 4} y={(shot.fromY + shot.toY) / 2 - 4} width="8" height="8" fill="#FFF1B8" />
                </g>
              )}

              {shot && (shot.kind === 'bolt' || shot.kind === 'feather' || shot.kind === 'shockring' || shot.kind === 'heart_bolt') && (
                <>
                  <line
                    x1={shot.fromX}
                    y1={shot.fromY}
                    x2={shot.toX}
                    y2={shot.toY}
                    stroke={shot.color}
                    strokeWidth={shot.kind === 'shockring' ? '10' : '6'}
                    opacity="0.6"
                  />
                  <line
                    x1={shot.fromX}
                    y1={shot.fromY}
                    x2={shot.toX}
                    y2={shot.toY}
                    stroke="#FFF1B8"
                    strokeWidth="2.5"
                  />
                </>
              )}

              {shot && shot.kind === 'arc' && (
                <>
                  <polyline points={arcPoints} fill="none" stroke="#FF2A3B" strokeWidth="6" opacity="0.55" />
                  <polyline points={arcPoints} fill="none" stroke="#E6E6EE" strokeWidth="2.5" />
                </>
              )}
            </svg>
          )}

          {/* Pixel Particle Sparks */}
          {sparks.map((sp, i) => (
            <span
              key={i}
              style={{
                left: `${Math.round(sp.x)}px`,
                top: `${Math.round(sp.y)}px`,
                width: `${sp.size}px`,
                height: `${sp.size}px`,
                backgroundColor: sp.color,
                opacity: Math.max(0, 1 - sp.life / sp.maxLife),
              }}
              className="absolute"
            />
          ))}
        </div>
      )}

      {/* Main Bigger Demon Robot Companion */}
      <div
        style={{
          left: `${Math.round(x)}px`,
          bottom: `${floorOffset}px`,
          width: `${ROBOT_WIDTH}px`,
        }}
        className="pointer-events-none fixed z-[45] select-none"
      >
        {isOverdrive && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -inset-7 bg-[#FF2A3B]/25 blur-xl animate-pulse"
          />
        )}

        {!hiddenInPortal && (
          <div
            aria-hidden="true"
            style={{
              transform: `scaleX(${(isDancing ? 1.2 : shadowScale).toFixed(2)})`,
              opacity: (isDancing ? 0.85 : shadowOpacity).toFixed(2),
              backgroundColor: isLagged ? '#00E5FF' : isListening || isCharging || isOverdrive ? '#FF2A3B' : '#000000',
            }}
            className="pointer-events-none mx-auto h-2.5 w-16 blur-sm transition-colors"
          />
        )}

        {/* Thought / Lag / Status Bubble */}
        {(isThinking || isSearching || isLagged || Boolean(statusText)) && !isListening && !hiddenInPortal && (
          <div
            aria-live="polite"
            className={`pointer-events-none absolute z-50 flex flex-col ${
              nearRightHalf ? 'right-0 items-end' : 'left-0 items-start'
            }`}
            style={
              nearTopEdge
                ? { top: `calc(100% + 10px - ${Math.round(yFromFloor)}px)` }
                : { bottom: `${Math.round(yFromFloor) + ROBOT_HEIGHT + 12}px` }
            }
          >
            <div
              style={{ maxWidth: `${Math.round(statusBubbleMaxW)}px` }}
              className={`hud-panel-sm flex items-center gap-2 px-3 py-2 font-mono text-[11px] font-medium text-[#E6E6EE] shadow-[0_12px_28px_rgba(0,0,0,0.75)] ${
                isLagged ? 'border-cyan-400 bg-[#0F1722]' : 'border-[#FF2A3B]/55 bg-[#16161C]'
              }`}
            >
              {statusText ? (
                <span className="line-clamp-2 leading-snug break-words [overflow-wrap:anywhere]">{statusText}</span>
              ) : isLagged ? (
                <span className="whitespace-nowrap text-cyan-300">
                  SIGNAL LAGGED ⚡ [{effectiveMode.toUpperCase()}]
                </span>
              ) : isSearching ? (
                <>
                  <Search className="h-3.5 w-3.5 shrink-0 text-[#FF2A3B]" aria-hidden="true" />
                  <span className="whitespace-nowrap">SCANNING…</span>
                </>
              ) : (
                <>
                  <span className="flex shrink-0 items-center gap-1" aria-hidden="true">
                    <span className="h-1.5 w-1.5 animate-pulse bg-[#FF2A3B]" />
                    <span className="h-1.5 w-1.5 animate-pulse bg-[#FF5533] [animation-delay:120ms]" />
                    <span className="h-1.5 w-1.5 animate-pulse bg-[#FF7B54] [animation-delay:240ms]" />
                  </span>
                  <span className="whitespace-nowrap">THINKING…</span>
                </>
              )}
            </div>
          </div>
        )}

        {/* Live Voice Transcript Bubble */}
        {isListening && (
          <div
            className="hud-panel-sm pointer-events-auto absolute z-50 border-[#FF2A3B] bg-[#0F0F12] p-3 shadow-[0_14px_40px_rgba(0,0,0,0.85)]"
            style={{
              left: `${Math.round(listenOffsetLeft)}px`,
              width: `${Math.round(listenBubbleW)}px`,
              ...(nearTopEdge
                ? { top: `calc(100% + 12px - ${Math.round(yFromFloor)}px)` }
                : { bottom: `${Math.round(yFromFloor) + ROBOT_HEIGHT + 16}px` }),
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-[#FF2A3B]">
                <span className="h-2 w-2 animate-hud-pulse bg-[#FF2A3B]" />
                Listening
              </span>
            </div>

            <p className="mt-1.5 min-h-[20px] break-words text-xs leading-relaxed text-[#E6E6EE]">
              {liveTranscript.trim() || 'Speak your command now…'}
            </p>

            {(liveTranscript.trim() || silenceProgress > 0) && (
              <div className="mt-2 h-1.5 overflow-hidden bg-[#2C2C36]">
                <div
                  className="h-full bg-gradient-to-r from-[#FF2A3B] to-[#FF5533] transition-[width] duration-75"
                  style={{ width: `${Math.max(0, (1 - silenceProgress) * 100)}%` }}
                />
              </div>
            )}
            <p className="mt-1 font-mono text-[10px] text-[#7E7E90] tabular-nums">
              {liveTranscript.trim()
                ? `Auto-sending in ${Math.max(1, Math.ceil((1 - silenceProgress) * 3))}s`
                : silenceProgress > 0
                ? `Picking randomly in ${Math.max(1, Math.ceil((1 - silenceProgress) * 5))}s…`
                : 'Pause 3s when done'}
            </p>
          </div>
        )}

        {/* Robot Interactive Trigger */}
        <button
          type="button"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onTap();
            }
          }}
          aria-label={
            isBirdForm
              ? 'Justice companion transformed into Crimson Bird — tap to chat or grab to interrupt'
              : isListening
              ? 'Justice is listening — tap to open'
              : isOpen
              ? 'Close Justice assistant'
              : 'Open Justice assistant'
          }
          aria-expanded={isOpen}
          title={
            effectiveMode === 'dynamic'
              ? 'Dynamic mode · Tap to chat or drag & throw to interrupt!'
              : 'Normal low-end mode · Tap to chat or drag & throw!'
          }
          style={{
            transform: `translateY(${(-yFromFloor).toFixed(1)}px) rotate(${tiltAngle.toFixed(
              1
            )}deg) scale(${squash.sx.toFixed(2)}, ${squash.sy.toFixed(2)})`,
            opacity: hiddenInPortal ? 0 : 1,
          }}
          className="pointer-events-auto relative -mt-2 flex touch-none cursor-grab flex-col items-center rounded-xl transition-opacity duration-150 active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FF2A3B]"
        >
          {isListening && (
            <span className="pointer-events-none absolute inset-0 animate-ping border-2 border-[#FF2A3B]/55" />
          )}

          <div className={`relative ${danceClass}`}>
            {isBirdForm ? (
              <div style={{ transform: `scaleX(${facing})` }}>
                <PixelBirdFormSprite flap={wingFrame === 0} />
              </div>
            ) : (
              <DemonRobotPixelSprite
                mood={mood}
                voiceMode={voiceMode}
                isPlaying={isPlaying}
                isDancing={isDancing}
                danceStep={danceStyleIdx}
                isVictory={isVictory}
                isCharging={isCharging}
                isOverdrive={isOverdrive}
                isBlocking={isBlocking}
                isLagged={isLagged}
                hasKatana={hasKatana}
                isDrinkingCoffee={isDrinkingCoffee}
                isSipping={demonSipping}
                isBounced={isBouncedFace}
                isThrown={isThrown || dragging}
                blink={blink}
                eqPulse={eqPulse}
                wingFrame={wingFrame}
                scanOffset={scanOffset}
                facing={facing}
                showCannon={isDynamic && (isCharging || Boolean(shot) || Boolean(enemy))}
              />
            )}

            {voiceMode === 'armed' && !hiddenInPortal && (
              <span
                title="Wake phrase ready"
                className="absolute right-0 top-0 flex h-4 w-4 items-center justify-center border border-[#0F0F12] bg-emerald-500 text-[#0F0F12]"
              >
                <Mic className="h-2.5 w-2.5" aria-hidden="true" />
              </span>
            )}
          </div>
        </button>
      </div>
    </>
  );
}
