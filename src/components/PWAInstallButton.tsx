import { X } from 'lucide-react';
import { useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { JusticeLogoMark } from './JusticeLogo';

export function PWAInstallButton({ compact = false }: { compact?: boolean }) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;

  const handleClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (!accepted) {
        return;
      }
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      {compact ? (
        <button
          type="button"
          onClick={handleClick}
          aria-label="Add Justice to Home Screen"
          title="Add to Home Screen"
          className="hud-btn inline-flex h-9 items-center gap-1.5 border border-[#2C2C36] bg-[#16161C] px-2.5 text-[11px] font-medium text-[#E6E6EE] transition-colors hover:border-[#FF2A3B]/60 hover:bg-[#1C1C24] whitespace-nowrap"
        >
          <JusticeLogoMark className="h-4 w-4 shrink-0" />
          <span>Add App</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={handleClick}
          className="hud-btn flex min-h-[44px] w-full items-center justify-center gap-2 border border-[#2C2C36] bg-[#16161C] px-3 py-2 text-xs font-medium text-[#E6E6EE] transition-colors hover:border-[#FF2A3B]/60 hover:bg-[#1C1C24] whitespace-nowrap"
        >
          <JusticeLogoMark className="h-4 w-4 shrink-0" />
          Add to Home Screen
        </button>
      )}

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F0F12]/88 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-title"
        >
          <div className="hud-panel hud-reticles w-full max-w-sm border-[#2C2C36] bg-[#16161C] p-6">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <JusticeLogoMark className="h-10 w-10 shrink-0" />
                <h3 id="pwa-install-title" className="font-display text-base font-semibold text-[#E6E6EE]">
                  Add Justice to Home Screen
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install instructions"
                className="-mr-2 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center text-[#7E7E90] transition-colors hover:bg-[#1C1C24] hover:text-[#E6E6EE]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            {isIOS ? (
              <p className="mt-3 text-sm leading-relaxed text-[#A1A1B5]">
                1. Tap the <span className="font-medium text-[#E6E6EE]">Share</span> button in Safari.
                <br />
                2. Scroll down and select <span className="font-medium text-[#E6E6EE]">Add to Home Screen</span>.
              </p>
            ) : (
              <p className="mt-3 text-sm leading-relaxed text-[#A1A1B5]">
                Open your browser menu (<span className="font-medium text-[#E6E6EE]">⋮</span> or <span className="font-medium text-[#E6E6EE]">Share</span>) and select{' '}
                <span className="font-medium text-[#E6E6EE]">Add to Home Screen</span> or{' '}
                <span className="font-medium text-[#E6E6EE]">Install app</span> to create a shortcut.
              </p>
            )}
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="hud-btn mt-5 min-h-[44px] w-full border border-[#FF2A3B]/45 bg-[#1C1C24] py-2.5 text-sm font-medium text-[#E6E6EE] transition-colors hover:border-[#FF2A3B]"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
}
