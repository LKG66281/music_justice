import { WifiOff, X } from 'lucide-react';
import { Component, useCallback, useEffect, useState, type ReactNode } from 'react';
import { AmbientCanvas } from './components/AmbientCanvas';
import { AppDownloadBanner } from './components/AppDownloadBanner';
import { CreateChatGroupModal } from './components/CreateChatGroupModal';
import { FloatingAIChat } from './components/FloatingAIChat';
import { ForceUpdateLockScreen } from './components/ForceUpdateLockScreen';
import { FullPlayer } from './components/FullPlayer';
import { MiniPlayer } from './components/MiniPlayer';
import { DesktopSidebar, MobileBottomNav, MobileTopHeader } from './components/Navigation';
import { RobotModeToggle } from './components/RobotModeToggle';
import { AboutScreen } from './components/screens/AboutScreen';
import { AdminScreen } from './components/screens/AdminScreen';
import { AIAssistantScreen } from './components/screens/AIAssistantScreen';
import { DiscoverScreen } from './components/screens/DiscoverScreen';
import { HomeScreen } from './components/screens/HomeScreen';
import { LibraryScreen } from './components/screens/LibraryScreen';
import { ProfileScreen } from './components/screens/ProfileScreen';
import { SearchScreen } from './components/screens/SearchScreen';
import { SocialScreen } from './components/screens/SocialScreen';
import { StartupIntro } from './components/StartupIntro';
import { PersistentYouTubeStage } from './components/YouTubeEmbedPlayer';
import { useAuth } from './context/AuthContext';
import { ChatProvider } from './context/ChatContext';
import { PlayerProvider, usePlayer } from './context/PlayerContext';
import { RoomsProvider } from './context/RoomsContext';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useWakeLock } from './hooks/useWakeLock';
import {
  clearClientSessionState,
  getVersionGateState,
  subscribeVersionGate,
  type VersionGateLockState,
} from './lib/versionGateClient';

function AppShell() {
  const {
    activeScreen,
    accentColor,
    isPlaying,
    currentTrack,
    playerError,
    clearPlayerError,
    dynamicMode,
  } = usePlayer();
  const { isAnalyticsAdmin } = useAuth();
  const isOnline = useOnlineStatus();
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [introDone, setIntroDone] = useState(false);

  const handleIntroComplete = useCallback(() => {
    setIntroDone(true);
  }, []);

  useWakeLock(true);

  const renderScreen = () => {
    switch (activeScreen) {
      case 'home':
        return <HomeScreen />;
      case 'search':
        return <SearchScreen />;
      case 'discover':
        return <DiscoverScreen />;
      case 'assistant':
        return <AIAssistantScreen />;
      case 'library':
        return <LibraryScreen />;
      case 'social':
        return <SocialScreen />;
      case 'profile':
        return <ProfileScreen />;
      case 'about':
        return <AboutScreen />;
      case 'admin':
        return isAnalyticsAdmin ? <AdminScreen /> : <HomeScreen />;
      default:
        return <HomeScreen />;
    }
  };

  return (
    <div className="relative min-h-screen max-w-full overflow-x-clip bg-[#0F0F12] text-[#E6E6EE]">
      <StartupIntro onComplete={handleIntroComplete} />
      <AmbientCanvas accentColor={accentColor} isPlaying={isPlaying} dynamicMode={dynamicMode} />

      <div className="relative z-10 flex min-h-screen max-w-full overflow-x-clip">
        <DesktopSidebar />

        <div className="flex min-w-0 max-w-full flex-1 flex-col overflow-x-clip">
          <MobileTopHeader />

          <header className="sticky top-0 z-20 hidden h-12 items-center justify-between border-b-2 border-[#2C2C36] bg-[#0F0F12]/92 px-6 backdrop-blur-sm md:flex">
            <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-widest text-[#7E7E90]">
              <span className="h-1.5 w-1.5 bg-[#FF2A3B]" aria-hidden="true" />
              <span>{activeScreen}</span>
            </div>
            <RobotModeToggle />
          </header>

          <AppDownloadBanner />

          {!isOnline && (
            <div
              role="status"
              className="flex items-center justify-center gap-2 border-b-2 border-[#FF5533]/40 bg-[#16161C] px-4 py-2 font-mono text-xs text-[#FF7B54]"
            >
              <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>You are offline. Cached app shell and local library remain available.</span>
            </div>
          )}

          {playerError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 border-b-2 border-[#FF2A3B]/45 bg-[#4A0E16]/45 px-4 py-2 text-xs text-[#E6E6EE]"
            >
              <span className="min-w-0 break-words">{playerError}</span>
              <button
                type="button"
                onClick={clearPlayerError}
                aria-label="Dismiss audio error"
                className="-my-2 -mr-2 flex h-11 w-11 shrink-0 items-center justify-center text-[#E6E6EE] transition-colors hover:bg-white/[0.08]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}

          <main
            className={`mx-auto w-full min-w-0 max-w-6xl flex-1 overflow-x-clip px-4 py-6 sm:px-6 lg:px-10 lg:py-9 ${
              currentTrack
                ? 'pb-[calc(10rem+env(safe-area-inset-bottom,0px))] md:pb-36'
                : 'pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] md:pb-24'
            }`}
          >
            {renderScreen()}
          </main>
        </div>
      </div>

      {introDone && (
        <FloatingAIChat
          isOpen={aiDrawerOpen}
          onToggle={() => setAiDrawerOpen((prev) => !prev)}
          onClose={() => setAiDrawerOpen(false)}
        />
      )}
      <CreateChatGroupModal />
      <MiniPlayer />
      <MobileBottomNav />
      <FullPlayer />
      <PersistentYouTubeStage />
    </div>
  );
}

class AppErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Unexpected rendering error' };
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center bg-[#0F0F12] px-6 text-center text-[#E6E6EE]">
          <div className="hud-panel max-w-md border-[#2C2C36] bg-[#16161C] p-6">
            <h1 className="font-display text-lg font-bold text-[#FF2A3B]">JUSTICE x KOVA</h1>
            <p className="mt-2 text-sm text-[#A1A1B5]">
              Something interrupted the screen ({this.state.message}).
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="hud-btn mt-4 min-h-[42px] bg-[#FF2A3B] px-5 text-xs font-semibold text-[#0F0F12]"
            >
              Reload App
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function GatedAppContent() {
  const { user, signOutUser } = useAuth();
  const [versionGate, setVersionGate] = useState<VersionGateLockState>(() => getVersionGateState());

  useEffect(() => {
    setVersionGate(getVersionGateState());
    return subscribeVersionGate((nextState) => {
      setVersionGate(nextState);
    });
  }, []);

  useEffect(() => {
    if (!versionGate.locked) return;
    clearClientSessionState();
    if (user) {
      void signOutUser().catch(() => undefined);
    }
  }, [versionGate.locked, user, signOutUser]);

  if (versionGate.locked) {
    return <ForceUpdateLockScreen lockState={versionGate} />;
  }

  return (
    <ChatProvider>
      <RoomsProvider>
        <AppShell />
      </RoomsProvider>
    </ChatProvider>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <PlayerProvider>
        <GatedAppContent />
      </PlayerProvider>
    </AppErrorBoundary>
  );
}
