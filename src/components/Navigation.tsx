import {
  Compass,
  Home,
  Info,
  Library,
  LogIn,
  MessageSquare,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  User,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useChat } from '../context/ChatContext';
import { type AppScreen, usePlayer } from '../context/PlayerContext';
import { useRooms } from '../context/RoomsContext';
import { JusticeLogo } from './JusticeLogo';
import { PWAInstallButton } from './PWAInstallButton';
import { RobotModeToggle } from './RobotModeToggle';
import { SafeImage } from './SafeImage';

interface NavItem {
  id: AppScreen;
  label: string;
  shortLabel: string;
  icon: typeof Home;
}

const ALL_NAV_ITEMS: NavItem[] = [
  { id: 'home', label: 'Home', shortLabel: 'Home', icon: Home },
  { id: 'search', label: 'Search', shortLabel: 'Search', icon: Search },
  { id: 'discover', label: 'Discover', shortLabel: 'Discover', icon: Compass },
  { id: 'assistant', label: 'Music Assistant', shortLabel: 'Assistant', icon: Sparkles },
  { id: 'library', label: 'Library', shortLabel: 'Library', icon: Library },
  { id: 'social', label: 'Social & Groups', shortLabel: 'Social', icon: Users },
  { id: 'profile', label: 'Profile', shortLabel: 'Profile', icon: User },
  { id: 'about', label: 'About', shortLabel: 'About', icon: Info },
];

const MOBILE_TABS: NavItem[] = [
  ALL_NAV_ITEMS[0], // Home
  ALL_NAV_ITEMS[1], // Search
  ALL_NAV_ITEMS[2], // Discover
  ALL_NAV_ITEMS[5], // Social
  ALL_NAV_ITEMS[4], // Library
];

export function DesktopSidebar() {
  const { activeScreen, setActiveScreen } = usePlayer();
  const { user, profile, isAnalyticsAdmin } = useAuth();
  const {
    groups,
    activeGroupId,
    unreadGroupIds,
    hasSocialNotification,
    openGroupChat,
    openCreateModal,
  } = useChat();
  const { requestSocialTab } = useRooms();

  return (
    <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col overflow-hidden border-r-2 border-[#2C2C36] bg-[#0F0F12] px-3.5 py-4 md:flex">
      <button
        type="button"
        onClick={() => setActiveScreen('home')}
        className="mb-4 flex min-h-[42px] shrink-0 items-center px-2 text-left whitespace-nowrap transition-opacity hover:opacity-90"
      >
        <JusticeLogo
          markClassName="h-7 w-7 shrink-0"
          wordmarkClassName="font-pixel text-base font-bold tracking-[0.14em] text-[#E6E6EE]"
        />
      </button>

      {/* Scrollable middle region so Nav + Chat Groups never get covered by bottom footer */}
      <div className="justice-scrollbar min-h-0 flex-1 overflow-y-auto pr-0.5">
        <nav aria-label="Primary navigation" className="flex flex-col gap-0.5">
          {ALL_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeScreen === item.id;
            const showSocialUnread = item.id === 'social' && hasSocialNotification;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveScreen(item.id)}
                className={`hud-btn relative flex min-h-[38px] items-center gap-3 border px-3 py-1.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'border-[#FF2A3B]/60 bg-[#16161C] text-[#E6E6EE]'
                    : 'border-transparent text-[#7E7E90] hover:border-[#2C2C36] hover:bg-[#16161C]/70 hover:text-[#E6E6EE]'
                }`}
                aria-current={active ? 'page' : undefined}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 bg-[#FF2A3B]"
                  />
                )}
                <Icon
                  className={`h-4 w-4 shrink-0 ${active ? 'text-[#FF2A3B]' : 'text-[#7E7E90]'}`}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate text-left font-display text-xs tracking-wide">{item.label}</span>
                {showSocialUnread && (
                  <span
                    aria-label="Unread chat messages"
                    className="h-2 w-2 shrink-0 bg-[#FF2A3B] shadow-[0_0_8px_rgba(255,42,59,0.75)]"
                  />
                )}
              </button>
            );
          })}
          {isAnalyticsAdmin && (() => {
            const active = activeScreen === 'admin';
            return (
              <button
                type="button"
                onClick={() => setActiveScreen('admin')}
                className={`hud-btn relative flex min-h-[38px] items-center gap-3 border px-3 py-1.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'border-[#FF2A3B]/60 bg-[#16161C] text-[#E6E6EE]'
                    : 'border-transparent text-[#7E7E90] hover:border-[#2C2C36] hover:bg-[#16161C]/70 hover:text-[#E6E6EE]'
                }`}
                aria-current={active ? 'page' : undefined}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 bg-[#FF2A3B]"
                  />
                )}
                <ShieldCheck
                  className={`h-4 w-4 shrink-0 ${active ? 'text-[#FF2A3B]' : 'text-[#7E7E90]'}`}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate text-left font-display text-xs tracking-wide">Analytics</span>
              </button>
            );
          })()}
        </nav>

        {/* Chat Groups Section */}
        <div className="mt-4 min-h-[120px] border-t-2 border-[#2C2C36] pt-3">
          <div className="mb-1.5 flex items-center justify-between px-2.5">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[#7E7E90]">
              Chat Groups
            </span>
            <button
              type="button"
              onClick={openCreateModal}
              aria-label="Create chat group or add people"
              title="Create chat group"
              className="-my-2 -mr-2 flex h-9 w-9 items-center justify-center text-[#7E7E90] transition-colors hover:bg-[#16161C] hover:text-[#FF2A3B]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-0.5">
            {!user ? (
              <button
                type="button"
                onClick={openCreateModal}
                className="flex min-h-[40px] w-full items-center gap-2.5 border border-transparent px-2.5 py-2 text-left text-xs text-[#7E7E90] transition-colors hover:border-[#2C2C36] hover:bg-[#16161C] hover:text-[#E6E6EE]"
              >
                <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[#7E7E90]" aria-hidden="true" />
                <span className="truncate">Start a group chat</span>
              </button>
            ) : groups.length === 0 ? (
              <button
                type="button"
                onClick={openCreateModal}
                className="flex min-h-[40px] w-full items-center gap-2.5 border border-transparent px-2.5 py-2 text-left text-xs text-[#7E7E90] transition-colors hover:border-[#2C2C36] hover:bg-[#16161C] hover:text-[#E6E6EE]"
              >
                <Plus className="h-3.5 w-3.5 shrink-0 text-[#7E7E90]" aria-hidden="true" />
                <span className="truncate">Create your first group</span>
              </button>
            ) : (
              groups.map((grp) => {
                const isSelected = activeScreen === 'social' && activeGroupId === grp.id;
                const hasUnread = unreadGroupIds.has(grp.id);
                return (
                  <button
                    key={grp.id}
                    type="button"
                    onClick={() => {
                      openGroupChat(grp.id);
                      requestSocialTab('groups');
                      setActiveScreen('social');
                    }}
                    className={`hud-btn relative flex min-h-[42px] w-full items-center gap-2.5 border px-2.5 py-1.5 text-left transition-colors ${
                      isSelected
                        ? 'border-[#FF2A3B]/55 bg-[#16161C] text-[#E6E6EE]'
                        : hasUnread
                        ? 'border-transparent text-[#E6E6EE] hover:bg-[#16161C]/70'
                        : 'border-transparent text-[#7E7E90] hover:bg-[#16161C]/70 hover:text-[#E6E6EE]'
                    }`}
                  >
                    {isSelected && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 bg-[#FF2A3B]"
                      />
                    )}
                    <MessageSquare
                      className={`h-3.5 w-3.5 shrink-0 ${isSelected ? 'text-[#FF2A3B]' : 'text-[#7E7E90]'}`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <p className={`truncate text-xs ${hasUnread ? 'font-semibold text-[#E6E6EE]' : 'font-medium'}`}>
                        {grp.name}
                      </p>
                      <p className="truncate font-mono text-[10px] text-[#7E7E90] tabular-nums">
                        {grp.memberIds.length} {grp.memberIds.length === 1 ? 'member' : 'members'}
                      </p>
                    </div>
                    {hasUnread && (
                      <span
                        aria-label={`Unread messages in ${grp.name}`}
                        className="h-2 w-2 shrink-0 bg-[#FF2A3B] shadow-[0_0_8px_rgba(255,42,59,0.75)]"
                      />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Bottom Footer */}
      <div className="mt-3 shrink-0 space-y-2 border-t-2 border-[#2C2C36] pt-3">
        <PWAInstallButton />
        {!user ? (
          <button
            type="button"
            onClick={() => setActiveScreen('profile')}
            className="hud-btn flex min-h-[42px] w-full items-center justify-center gap-2 border-2 border-[#2C2C36] bg-[#16161C] px-3 py-2 font-display text-xs font-semibold text-[#E6E6EE] transition-colors hover:border-[#FF2A3B] hover:bg-[#1C1C24]"
          >
            <LogIn className="h-3.5 w-3.5 text-[#FF2A3B]" aria-hidden="true" />
            <span>Log in / Sign up</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setActiveScreen('profile')}
            className="hud-btn flex min-h-[42px] w-full items-center gap-2.5 border border-transparent px-2 py-1.5 text-left transition-colors hover:border-[#2C2C36] hover:bg-[#16161C]"
          >
            {(profile?.avatarUrl || user.photoURL) ? (
              <SafeImage
                src={profile?.avatarUrl || user.photoURL || undefined}
                alt={profile?.displayName ?? 'Profile'}
                className="h-8 w-8 shrink-0 border-2 border-[#2C2C36]"
              />
            ) : (
              <div className="flex h-8 w-8 shrink-0 items-center justify-center border-2 border-[#2C2C36] bg-[#16161C] text-[#7E7E90]">
                <User className="h-4 w-4" aria-hidden="true" />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium text-[#E6E6EE]">
                {profile?.displayName ?? user.displayName ?? 'Listener'}
              </p>
              {profile?.username && (
                <p className="truncate font-mono text-[10px] text-[#7E7E90]">@{profile.username}</p>
              )}
            </div>
          </button>
        )}
      </div>
    </aside>
  );
}

export function MobileTopHeader() {
  const { activeScreen, setActiveScreen } = usePlayer();
  const { isAnalyticsAdmin } = useAuth();

  return (
    <header className="sticky top-0 z-30 border-b-2 border-[#2C2C36] bg-[#0F0F12]/95 pt-safe-header backdrop-blur-sm md:hidden">
      <div className="flex h-13 items-center justify-between gap-2 px-3">
        <button
          type="button"
          onClick={() => setActiveScreen('home')}
          className="flex h-11 shrink-0 items-center whitespace-nowrap"
        >
          <JusticeLogo
            markClassName="h-6 w-6 shrink-0"
            wordmarkClassName="font-pixel text-sm font-bold tracking-[0.12em] text-[#E6E6EE]"
          />
        </button>

        <div className="flex min-w-0 items-center gap-0.5">
          <RobotModeToggle compact />
          {isAnalyticsAdmin && (
            <button
              type="button"
              onClick={() => setActiveScreen('admin')}
              aria-label="Admin Analytics"
              aria-current={activeScreen === 'admin' ? 'page' : undefined}
              className={`relative flex h-10 w-9 items-center justify-center transition-colors ${
                activeScreen === 'admin' ? 'text-[#FF2A3B]' : 'text-[#7E7E90] hover:text-[#E6E6EE]'
              }`}
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {activeScreen === 'admin' && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-1 left-1/2 h-[2px] w-4 -translate-x-1/2 bg-[#FF2A3B]"
                />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveScreen('about')}
            aria-label="About Justice"
            aria-current={activeScreen === 'about' ? 'page' : undefined}
            className={`relative flex h-10 w-9 items-center justify-center transition-colors ${
              activeScreen === 'about' ? 'text-[#FF2A3B]' : 'text-[#7E7E90] hover:text-[#E6E6EE]'
            }`}
          >
            <Info className="h-4 w-4" aria-hidden="true" />
            {activeScreen === 'about' && (
              <span
                aria-hidden="true"
                className="absolute bottom-1 left-1/2 h-[2px] w-4 -translate-x-1/2 bg-[#FF2A3B]"
              />
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveScreen('profile')}
            aria-label="Profile"
            aria-current={activeScreen === 'profile' ? 'page' : undefined}
            className={`relative flex h-10 w-9 items-center justify-center transition-colors ${
              activeScreen === 'profile' ? 'text-[#FF2A3B]' : 'text-[#7E7E90] hover:text-[#E6E6EE]'
            }`}
          >
            <User className="h-4 w-4" aria-hidden="true" />
            {activeScreen === 'profile' && (
              <span
                aria-hidden="true"
                className="absolute bottom-1 left-1/2 h-[2px] w-4 -translate-x-1/2 bg-[#FF2A3B]"
              />
            )}
          </button>
        </div>
      </div>
    </header>
  );
}

export function MobileBottomNav() {
  const { activeScreen, setActiveScreen } = usePlayer();
  const { hasSocialNotification } = useChat();

  return (
    <nav
      aria-label="Mobile navigation"
      className="fixed bottom-0 left-0 right-0 z-40 border-t-2 border-[#2C2C36] bg-[#0F0F12] pb-safe md:hidden"
    >
      <div className="grid h-14 grid-cols-5 items-center">
        {MOBILE_TABS.map((item) => {
          const Icon = item.icon;
          const active = activeScreen === item.id;
          const showUnreadDot = item.id === 'social' && hasSocialNotification;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveScreen(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`relative flex h-full min-h-[44px] flex-col items-center justify-center gap-1 transition-colors ${
                active ? 'text-[#E6E6EE]' : 'text-[#7E7E90] hover:text-[#E6E6EE]'
              }`}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 left-1/2 h-[2px] w-7 -translate-x-1/2 bg-[#FF2A3B]"
                />
              )}
              <span className="relative inline-flex">
                <Icon
                  className={`h-5 w-5 ${active ? 'text-[#FF2A3B]' : 'text-[#7E7E90]'}`}
                  aria-hidden="true"
                />
                {showUnreadDot && (
                  <span
                    aria-label="Unread chat messages"
                    className="absolute -right-1.5 -top-1 h-2.5 w-2.5 bg-[#FF2A3B] ring-2 ring-[#0F0F12]"
                  />
                )}
              </span>
              <span className="font-display text-[9px] font-medium uppercase leading-none tracking-wide">{item.shortLabel}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
