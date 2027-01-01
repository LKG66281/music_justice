import { apiFetch, resolveApiUrl } from './apiOrigin';
import { getVersionGateState, subscribeVersionGate } from './versionGateClient';

type SocialEventCallback = (event: string, data: unknown) => void;

let sharedSource: EventSource | null = null;
const eventListeners = new Set<SocialEventCallback>();

export function closeSocialEventSource(): void {
  if (sharedSource) {
    try {
      sharedSource.close();
    } catch {
      // ignore
    }
    sharedSource = null;
  }
}

if (typeof window !== 'undefined') {
  subscribeVersionGate((state) => {
    if (state.locked) {
      closeSocialEventSource();
    }
  });
}

function ensureEventSource(): void {
  if (typeof window === 'undefined' || sharedSource) return;
  if (getVersionGateState().locked) return;
  try {
    sharedSource = new EventSource(resolveApiUrl('/api/social/stream'));
    sharedSource.addEventListener('social', (evt) => {
      let data: unknown = null;
      try {
        data = JSON.parse((evt as MessageEvent).data);
      } catch {
        data = null;
      }
      for (const cb of eventListeners) cb('social', data);
    });
    sharedSource.addEventListener('directory', (evt) => {
      let data: unknown = null;
      try {
        data = JSON.parse((evt as MessageEvent).data);
      } catch {
        data = null;
      }
      for (const cb of eventListeners) cb('directory', data);
    });
    sharedSource.onerror = () => {
      // Browser auto-reconnects SSE
    };
  } catch {
    sharedSource = null;
  }
}

export function subscribeSocialEvents(cb: SocialEventCallback): () => void {
  eventListeners.add(cb);
  ensureEventSource();
  return () => {
    eventListeners.delete(cb);
  };
}

export async function socialFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string; message?: string })?.error || (data as { message?: string })?.message || `Request failed (${res.status})`);
  }
  return data as T;
}
