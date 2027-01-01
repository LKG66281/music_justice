const DEFAULT_ACCENT_HEX = '#FF2A3B';
const DEFAULT_ACCENT_SOFT = '#4A0E16';

export function getActiveAccentHex(): string {
  return DEFAULT_ACCENT_HEX;
}

export function getActiveAccentSoft(): string {
  return DEFAULT_ACCENT_SOFT;
}

export function hasCustomAccentOverride(): boolean {
  return false;
}

export function subscribeAccentChange(_listener: (hex: string) => void): () => void {
  return () => {};
}

export function setAccentHex(_hex: string): void {
  // Locked cyber-demon obsidian & crimson theme
}

export function pickRandomVibrantHex(): string {
  return DEFAULT_ACCENT_HEX;
}

export function startDiscoCycle(): void {
  // Dance mode stays locked to obsidian/crimson/ember palette
}

export function stopDiscoCycleToRandomVibrant(): string {
  return DEFAULT_ACCENT_HEX;
}
