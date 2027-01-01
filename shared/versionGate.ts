export interface SemverParts {
  major: number;
  minor: number;
  patch: number;
  prerelease: string;
}

export interface ClientConfigUpdateUrls {
  androidApk: string | null;
  androidStore: string | null;
  iosStore: string | null;
  desktop: string | null;
}

export interface VersionGatePayload {
  ok: false;
  code: 'UPGRADE_REQUIRED';
  blocking: true;
  minSupportedVersion: string;
  latestVersion: string;
  currentVersion: string | null;
  platform: string | null;
  updateUrls: ClientConfigUpdateUrls;
  message: string;
}

const EXEMPT_API_PATHS = new Set([
  '/api/client-config',
  '/api/health',
  '/api/providers/status',
]);

export function isVersionGateExemptPath(pathname: string): boolean {
  if (!pathname.startsWith('/api/')) return true;
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return EXEMPT_API_PATHS.has(normalized);
}

export function normalizeSemver(raw?: string | null): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2] ?? 0);
  const patch = Number(match[3] ?? 0);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4] ? `-${match[4]}` : '';
  return `${major}.${minor}.${patch}${prerelease}`;
}

export function parseSemver(raw?: string | null): SemverParts | null {
  const normalized = normalizeSemver(raw);
  if (!normalized) return null;
  const [core, ...preParts] = normalized.split('-');
  const [maj, min, pat] = core.split('.').map((n) => Number(n));
  return {
    major: maj,
    minor: min,
    patch: pat,
    prerelease: preParts.join('-'),
  };
}

export function compareSemver(a?: string | null, b?: string | null): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  if (!pa.prerelease && !pb.prerelease) return 0;
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;

  const aIds = pa.prerelease.split('.');
  const bIds = pb.prerelease.split('.');
  const len = Math.max(aIds.length, bIds.length);
  for (let i = 0; i < len; i++) {
    const x = aIds[i];
    const y = bIds[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/.test(x) ? Number(x) : null;
    const yNum = /^\d+$/.test(y) ? Number(y) : null;
    if (xNum !== null && yNum !== null) {
      if (xNum !== yNum) return xNum > yNum ? 1 : -1;
    } else if (xNum !== null) {
      return -1;
    } else if (yNum !== null) {
      return 1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

export function isVersionBelowMinimum(
  clientVersion?: string | null,
  minSupportedVersion?: string | null,
): boolean {
  const normClient = normalizeSemver(clientVersion);
  const normMin = normalizeSemver(minSupportedVersion);
  if (!normClient || !normMin) return false;
  return compareSemver(normClient, normMin) < 0;
}

export function sanitizeUpdateUrl(raw?: string | null): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed || !/^https:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}
