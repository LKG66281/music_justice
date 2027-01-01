import { ArrowUpCircle, Download, ExternalLink, RefreshCw, ShieldAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/apiOrigin';
import {
  resolveUpdateTargetUrl,
  triggerNativeUpdate,
  type NativeUpdateResult,
  type UpdaterProgress,
} from '../lib/nativeUpdater';
import { detectRuntimePlatform } from '../lib/platformDetect';
import {
  evaluateClientConfigGate,
  hydrateNativeAppVersion,
  type ClientConfigGateFields,
  type VersionGateLockState,
} from '../lib/versionGateClient';

interface ForceUpdateLockScreenProps {
  lockState: VersionGateLockState;
}

export function ForceUpdateLockScreen({ lockState }: ForceUpdateLockScreenProps) {
  const detected = detectRuntimePlatform();
  const targetUrl = resolveUpdateTargetUrl(lockState.updateUrls, detected);

  const [busy, setBusy] = useState(false);
  const [checkingServer, setCheckingServer] = useState(false);
  const [progress, setProgress] = useState<UpdaterProgress | null>(null);
  const [actionResult, setActionResult] = useState<NativeUpdateResult | null>(null);
  const [recheckNotice, setRecheckNotice] = useState<string | null>(null);

  // Prevent Escape key dismissal or accidental keyboard bypass while update gate is active
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const primaryActionLabel = (() => {
    if (detected.runtime === 'native_android' || detected.os === 'android') {
      return 'Update Android App';
    }
    if (detected.runtime === 'native_ios' || detected.os === 'ios') {
      return 'Update on App Store';
    }
    if (detected.runtime === 'desktop_tauri' || detected.runtime === 'desktop_electron') {
      return 'Download & Install Update';
    }
    return targetUrl ? 'Download Latest App' : 'Reload App';
  })();

  const handleTriggerUpdate = async () => {
    setBusy(true);
    setRecheckNotice(null);
    setActionResult(null);
    try {
      if (detected.isBrowser && !targetUrl) {
        window.location.reload();
        return;
      }
      const res = await triggerNativeUpdate(lockState, (next) => setProgress(next));
      setActionResult(res);
    } finally {
      setBusy(false);
    }
  };

  const handleRecheckServer = async () => {
    setCheckingServer(true);
    setRecheckNotice(null);
    try {
      const currentVer = await hydrateNativeAppVersion();
      const res = await apiFetch('/api/client-config', { cache: 'no-store' });
      if (!res.ok) {
        setRecheckNotice(`Server returned HTTP ${res.status}. Update is still required.`);
        return;
      }
      const cfg = (await res.json().catch(() => null)) as ClientConfigGateFields | null;
      const evaluated = evaluateClientConfigGate(cfg, currentVer);
      if (evaluated.locked) {
        setRecheckNotice(
          `Running v${evaluated.currentVersion}; server still requires v${evaluated.minSupportedVersion}+.`,
        );
      }
    } catch {
      setRecheckNotice('Unable to reach server. Install the update and try again.');
    } finally {
      setCheckingServer(false);
    }
  };

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="force-update-title"
      aria-describedby="force-update-description"
      data-testid="force-update-lock-screen"
      className="fixed inset-0 z-[200] flex min-h-screen items-center justify-center overflow-y-auto bg-[#0F0F12]/98 px-4 py-8 text-[#E6E6EE] backdrop-blur-md"
    >
      <div className="hud-panel w-full max-w-lg border-2 border-[#FF2A3B]/65 bg-[#16161C] p-6 shadow-2xl sm:p-8">
        <div className="flex items-start justify-between gap-4 border-b-2 border-[#2C2C36] pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center border-2 border-[#FF2A3B]/60 bg-[#FF2A3B]/15 text-[#FF2A3B]">
              <ShieldAlert className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <p className="font-mono text-[10px] uppercase tracking-widest text-[#FF7B54]">
                Mandatory Security &amp; Compatibility Gate
              </p>
              <h1 id="force-update-title" className="font-display text-xl font-bold tracking-tight text-[#E6E6EE]">
                Update Required
              </h1>
            </div>
          </div>
          <span className="border border-[#2C2C36] bg-[#0F0F12] px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider text-[#A1A1B5]">
            {detected.runtimeLabel}
          </span>
        </div>

        <p id="force-update-description" className="mt-4 text-sm leading-relaxed text-[#C7C7D4]">
          {lockState.message ||
            `Your current version (v${lockState.currentVersion}) is out of date. Audio playback and routes are locked until you update to v${lockState.minSupportedVersion} or newer.`}
        </p>

        <div className="mt-5 grid grid-cols-3 gap-2 border-2 border-[#2C2C36] bg-[#0F0F12] p-3 font-mono text-xs">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[#7E7E90]">Installed</div>
            <div className="mt-1 font-semibold text-[#FF7B54]">v{lockState.currentVersion}</div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[#7E7E90]">Minimum</div>
            <div className="mt-1 font-semibold text-[#E6E6EE]">v{lockState.minSupportedVersion}</div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[#7E7E90]">Latest</div>
            <div className="mt-1 font-semibold text-[#5EEAD4]">v{lockState.latestVersion}</div>
          </div>
        </div>

        {progress && (
          <div
            role="status"
            aria-live="polite"
            className="mt-4 border-2 border-[#2C2C36] bg-[#0F0F12] p-3 text-xs text-[#C7C7D4]"
          >
            <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
              <span>{progress.message}</span>
              {progress.percent !== null && <span>{progress.percent}%</span>}
            </div>
            {progress.percent !== null && (
              <div className="mt-2 h-1.5 w-full overflow-hidden bg-[#2C2C36]">
                <div
                  className="h-full bg-[#FF2A3B] transition-all duration-200"
                  style={{ width: `${Math.max(4, Math.min(100, progress.percent))}%` }}
                />
              </div>
            )}
          </div>
        )}

        {actionResult && !progress && (
          <div
            role="status"
            className="mt-4 border border-[#2C2C36] bg-[#0F0F12] px-3 py-2 text-xs text-[#A1A1B5]"
          >
            {actionResult.message}
          </div>
        )}

        {recheckNotice && (
          <div
            role="status"
            className="mt-3 border border-[#FF5533]/40 bg-[#4A0E16]/30 px-3 py-2 text-xs text-[#FF9E8A]"
          >
            {recheckNotice}
          </div>
        )}

        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          <button
            type="button"
            disabled={busy}
            onClick={handleTriggerUpdate}
            data-testid="force-update-primary-btn"
            className="hud-btn flex min-h-[44px] flex-1 items-center justify-center gap-2 bg-[#FF2A3B] px-5 text-xs font-semibold uppercase tracking-wider text-[#0F0F12] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {detected.runtime === 'desktop_tauri' ? (
              <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <ArrowUpCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>{busy ? 'Starting Update...' : primaryActionLabel}</span>
          </button>

          <button
            type="button"
            disabled={checkingServer || busy}
            onClick={handleRecheckServer}
            data-testid="force-update-recheck-btn"
            className="hud-btn flex min-h-[44px] items-center justify-center gap-2 border-2 border-[#2C2C36] bg-[#0F0F12] px-4 text-xs font-semibold uppercase tracking-wider text-[#E6E6EE] transition-colors hover:border-[#4A4A5A] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 shrink-0 ${checkingServer ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{checkingServer ? 'Checking...' : 'Re-check Version'}</span>
          </button>
        </div>

        {targetUrl && (
          <div className="mt-4 flex items-center justify-between border-t border-[#2C2C36] pt-3 text-xs text-[#7E7E90]">
            <span>Direct installer / store link</span>
            <a
              href={targetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#E6E6EE] underline underline-offset-4 hover:text-[#FF2A3B]"
            >
              <span>Open Update URL</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
