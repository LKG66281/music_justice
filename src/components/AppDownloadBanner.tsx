import { Download, ExternalLink, Laptop, Monitor, Smartphone, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../lib/apiOrigin';
import {
  buildPlatformDownloadOptions,
  detectRuntimePlatform,
  getEnvDownloadLinks,
  sanitizeHttpsDownloadUrl,
  type PlatformDownloadLinks,
  type PlatformDownloadOption,
} from '../lib/platformDetect';

const DISMISS_SESSION_KEY = 'justice_download_banner_dismissed_v1';

function readDismissed(): boolean {
  try {
    return window.sessionStorage.getItem(DISMISS_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

function OsIcon({ os, className = 'h-4 w-4' }: { os: PlatformDownloadOption['id']; className?: string }) {
  if (os === 'android' || os === 'ios') return <Smartphone className={className} aria-hidden="true" />;
  if (os === 'macos') return <Laptop className={className} aria-hidden="true" />;
  return <Monitor className={className} aria-hidden="true" />;
}

export function AppDownloadBanner() {
  const platform = useMemo(() => detectRuntimePlatform(), []);
  const [dismissed, setDismissed] = useState<boolean>(() =>
    typeof window !== 'undefined' ? readDismissed() : true,
  );
  const [modalOpen, setModalOpen] = useState(false);
  const [links, setLinks] = useState<PlatformDownloadLinks>(() => getEnvDownloadLinks());

  useEffect(() => {
    if (!platform.isBrowser) return;
    apiFetch('/api/client-config')
      .then((r) =>
        r.ok && (r.headers.get('content-type') || '').includes('application/json') ? r.json() : null,
      )
      .then((cfg: { downloads?: Record<string, string | null> } | null) => {
        if (!cfg?.downloads) return;
        const envLinks = getEnvDownloadLinks();
        setLinks({
          android: sanitizeHttpsDownloadUrl(cfg.downloads.android) ?? envLinks.android,
          windows: sanitizeHttpsDownloadUrl(cfg.downloads.windows) ?? envLinks.windows,
          macos: sanitizeHttpsDownloadUrl(cfg.downloads.macos) ?? envLinks.macos,
          ios: sanitizeHttpsDownloadUrl(cfg.downloads.ios) ?? envLinks.ios,
          linux: sanitizeHttpsDownloadUrl(cfg.downloads.linux) ?? envLinks.linux,
        });
      })
      .catch(() => undefined);
  }, [platform.isBrowser]);

  // Never show when running inside the installed Android/iOS/Electron/PWA app
  if (!platform.isBrowser || dismissed) return null;

  const options = buildPlatformDownloadOptions(platform.os, links);
  const recommended = options[0];

  const handleDismiss = () => {
    setDismissed(true);
    try {
      window.sessionStorage.setItem(DISMISS_SESSION_KEY, '1');
    } catch {
      // ignore storage failure
    }
  };

  return (
    <>
      <div
        role="region"
        aria-label="Download app recommendation"
        className="border-b-2 border-[#2C2C36] bg-[#16161C]/96 px-4 py-2.5 sm:px-6"
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <span className="hud-btn inline-flex shrink-0 items-center gap-1.5 bg-[#FF2A3B]/18 px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-[#FF5533] border border-[#FF2A3B]/45">
              <OsIcon os={recommended.id} className="h-3.5 w-3.5" />
              {platform.osLabel}
            </span>
            <p className="min-w-0 truncate text-xs text-[#E6E6EE] sm:text-[13px]">
              <span className="font-semibold">For full functionality, download the app.</span>{' '}
              <span className="hidden text-[#A1A1B5] sm:inline">
                {recommended.id === 'ios'
                  ? 'Add to Home Screen from Safari for full app mode.'
                  : 'Skip web cookie limits with background & screen-off audio.'}
              </span>
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {recommended.url ? (
              <a
                href={recommended.url}
                target="_blank"
                rel="noopener noreferrer"
                className="hud-btn inline-flex min-h-[36px] items-center gap-1.5 bg-[#FF2A3B] px-3.5 font-display text-[11px] font-semibold tracking-wide text-[#0F0F12] transition-colors hover:bg-[#FF5533] whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                {recommended.actionLabel}
              </a>
            ) : (
              <button
                type="button"
                onClick={() => setModalOpen(true)}
                className="hud-btn inline-flex min-h-[36px] items-center gap-1.5 bg-[#FF2A3B] px-3.5 font-display text-[11px] font-semibold tracking-wide text-[#0F0F12] transition-colors hover:bg-[#FF5533] whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                {recommended.actionLabel}
              </button>
            )}
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="hud-btn hidden min-h-[36px] items-center border border-[#2C2C36] bg-[#1C1C24] px-3 text-[11px] font-medium text-[#E6E6EE] transition-colors hover:border-[#FF2A3B]/60 sm:inline-flex whitespace-nowrap"
            >
              All Platforms
            </button>
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Dismiss download banner"
              className="flex h-9 w-9 shrink-0 items-center justify-center text-[#7E7E90] transition-colors hover:bg-[#1C1C24] hover:text-[#E6E6EE]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F0F12]/88 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="download-app-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModalOpen(false);
          }}
        >
          <div className="hud-panel hud-reticles max-h-[88vh] w-full max-w-lg overflow-y-auto border-[#2C2C36] bg-[#16161C] p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-widest text-[#FF5533]">
                  Detected: {platform.osLabel} · {platform.runtimeLabel}
                </p>
                <h2
                  id="download-app-modal-title"
                  className="mt-1 font-display text-lg font-bold text-[#E6E6EE]"
                >
                  For full functionality, download the app
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-[#A1A1B5]">
                  Native apps run audio extraction on your own device IP — no web cookie setup, plus reliable screen-off background playback.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close download modal"
                className="-mr-2 -mt-2 flex h-10 w-10 shrink-0 items-center justify-center text-[#7E7E90] transition-colors hover:bg-[#1C1C24] hover:text-[#E6E6EE]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-5 space-y-2.5">
              {options.map((opt) => (
                <div
                  key={opt.id}
                  className={`hud-panel-sm flex flex-col gap-2.5 border p-3.5 sm:flex-row sm:items-center sm:justify-between ${
                    opt.recommended
                      ? 'border-[#FF2A3B]/65 bg-[#FF2A3B]/8'
                      : 'border-[#2C2C36] bg-[#1C1C24]/70'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <OsIcon os={opt.id} className="h-4 w-4 shrink-0 text-[#FF5533]" />
                      <span className="text-sm font-semibold text-[#E6E6EE]">{opt.label}</span>
                      <span className="font-mono text-[10px] uppercase tracking-wider text-[#7E7E90]">
                        {opt.packageLabel}
                      </span>
                      {opt.recommended && (
                        <span className="font-mono text-[9px] font-semibold uppercase tracking-wider text-[#FF2A3B]">
                          Your Device
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-[#A1A1B5]">{opt.description}</p>
                  </div>

                  <div className="shrink-0">
                    {opt.url ? (
                      <a
                        href={opt.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hud-btn inline-flex min-h-[38px] items-center gap-1.5 bg-[#FF2A3B] px-3.5 text-xs font-semibold text-[#0F0F12] transition-colors hover:bg-[#FF5533] whitespace-nowrap"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        {opt.actionLabel}
                      </a>
                    ) : opt.isIosGuide ? (
                      <span className="inline-block font-mono text-[10px] text-[#E6E6EE]">
                        Safari → Share → Add to Home Screen
                      </span>
                    ) : (
                      <span className="inline-block font-mono text-[10px] text-[#7E7E90]">
                        {opt.id === 'android' ? 'Build via npm run android:init' : 'Release link not configured'}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="hud-btn mt-5 min-h-[42px] w-full border border-[#2C2C36] bg-[#1C1C24] text-xs font-semibold text-[#E6E6EE] transition-colors hover:border-[#FF2A3B]/60"
            >
              Continue in Browser
            </button>
          </div>
        </div>
      )}
    </>
  );
}
