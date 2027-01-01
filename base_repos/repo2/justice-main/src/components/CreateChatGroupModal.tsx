import { LogIn, Users, X } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useChat } from '../context/ChatContext';
import { usePlayer } from '../context/PlayerContext';

export function CreateChatGroupModal() {
  const { user, signInWithGoogle, authBusy } = useAuth();
  const { isCreateModalOpen, closeCreateModal, createGroup } = useChat();
  const { setActiveScreen } = usePlayer();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isCreateModalOpen) return null;

  const resetAndClose = () => {
    setError(null);
    setName('');
    setDescription('');
    closeCreateModal();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || submitting) return;

    setSubmitting(true);
    setError(null);

    try {
      await createGroup(name, description, []);
      setActiveScreen('social');
      resetAndClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create chat group.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-group-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-[#121217] p-6 shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-[#19191F] text-[#E34855]">
              <Users className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <div>
              <h2 id="create-group-title" className="font-display text-base font-bold text-[#F4F1F2]">
                New Chat Group
              </h2>
              <p className="text-xs text-[#A1A1AA]">Private group chat with 2 synced music rooms</p>
            </div>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="Close modal"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#A1A1AA] transition-colors hover:bg-[#19191F] hover:text-[#F4F1F2]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {!user ? (
          <div className="mt-5 space-y-4">
            <p className="text-sm leading-relaxed text-[#A1A1AA]">
              Sign in with Google to create private chat groups, invite friends with custom roles, and share listening rooms.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={resetAndClose}
                className="min-h-[44px] rounded-xl border border-white/[0.08] bg-[#19191F] px-4 py-2.5 text-xs font-medium text-[#A1A1AA] hover:text-[#F4F1F2]"
              >
                Maybe later
              </button>
              <button
                type="button"
                onClick={() => {
                  signInWithGoogle().catch(() => undefined);
                }}
                disabled={authBusy}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#E34855] px-4 py-2.5 text-xs font-semibold text-[#09090C] hover:bg-[#E34855]/90 disabled:opacity-50"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                {authBusy ? 'Signing in…' : 'Log in / Sign up'}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-[#F4F1F2]">Group name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={60}
                required
                placeholder="e.g. Late Night Vibes"
                className="h-11 w-full rounded-xl border border-white/[0.08] bg-[#09090C] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[#E34855] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF2A3B]"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-[#F4F1F2]">Description (optional)</span>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={200}
                placeholder="Share tracks, playlists, and moods"
                className="h-11 w-full rounded-xl border border-white/[0.08] bg-[#09090C] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[#E34855] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF2A3B]"
              />
            </label>

            <p className="text-[11px] text-[#A1A1AA]">
              Once created, use Add Friends inside the group to invite members and set their roles.
            </p>

            {error && <p className="text-xs text-[#E34855]">{error}</p>}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={resetAndClose}
                className="min-h-[44px] rounded-xl border border-white/[0.08] bg-[#19191F] px-4 py-2.5 text-xs font-medium text-[#A1A1AA] hover:text-[#F4F1F2]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !name.trim()}
                className="min-h-[44px] rounded-xl bg-[#E34855] px-4 py-2.5 text-xs font-semibold text-[#09090C] transition-colors hover:bg-[#E34855]/90 disabled:opacity-50"
              >
                {submitting ? 'Creating…' : 'Create Group'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
