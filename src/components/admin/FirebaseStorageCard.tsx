import { Flame, Loader2, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  collection,
  getCountFromServer,
  getDocs,
  limit,
  query,
  type Firestore,
} from 'firebase/firestore';

export interface FirebaseCollectionStat {
  id: string;
  label: string;
  docCount: number;
  sampledDocs: number;
  measuredBytes: number;
  estimatedTotalBytes: number;
  isEstimated: boolean;
  error?: string;
}

export interface FirebaseStorageSnapshot {
  measuredAt: string;
  totalDocs: number;
  totalEstimatedBytes: number;
  limitBytes: number;
  collections: FirebaseCollectionStat[];
}

const FIRESTORE_SPARK_LIMIT_BYTES = 1024 * 1024 * 1024; // 1 GiB free tier storage quota
const SAMPLE_LIMIT = 250;
const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(3)} GB`;
}

function approxFirestoreDocBytes(docId: string, data: Record<string, unknown>): number {
  let jsonStr = '';
  try {
    jsonStr = JSON.stringify(data, (_key, value) => {
      if (value && typeof value === 'object' && 'seconds' in value && 'nanoseconds' in value) {
        return { _ts: value.seconds };
      }
      return value;
    });
  } catch {
    jsonStr = '';
  }
  const bodyBytes = encoder ? encoder.encode(jsonStr).length : jsonStr.length;
  // Firestore adds roughly doc-id + small metadata overhead per document (~32B + id length)
  return bodyBytes + docId.length + 32;
}

async function measureCollection(
  db: Firestore,
  collectionName: string,
  label: string,
): Promise<FirebaseCollectionStat> {
  try {
    const colRef = collection(db, collectionName);
    const [countSnap, sampleSnap] = await Promise.all([
      getCountFromServer(colRef),
      getDocs(query(colRef, limit(SAMPLE_LIMIT))),
    ]);
    const docCount = countSnap.data().count;
    let measuredBytes = 0;
    for (const d of sampleSnap.docs) {
      measuredBytes += approxFirestoreDocBytes(d.id, d.data() as Record<string, unknown>);
    }
    const sampledDocs = sampleSnap.docs.length;
    const isEstimated = docCount > sampledDocs && sampledDocs > 0;
    const estimatedTotalBytes = isEstimated
      ? Math.round((measuredBytes / sampledDocs) * docCount)
      : measuredBytes;

    return {
      id: collectionName,
      label,
      docCount,
      sampledDocs,
      measuredBytes,
      estimatedTotalBytes,
      isEstimated,
    };
  } catch (err) {
    return {
      id: collectionName,
      label,
      docCount: 0,
      sampledDocs: 0,
      measuredBytes: 0,
      estimatedTotalBytes: 0,
      isEstimated: false,
      error: err instanceof Error ? err.message.slice(0, 80) : 'Unavailable',
    };
  }
}

async function measurePublicLiveRoomMessages(
  db: Firestore,
): Promise<FirebaseCollectionStat> {
  try {
    const roomsSnap = await getDocs(query(collection(db, 'liveRooms'), limit(20)));
    let docCount = 0;
    let measuredBytes = 0;
    let sampledDocs = 0;
    let isEstimated = false;

    await Promise.all(
      roomsSnap.docs.map(async (roomDoc) => {
        const msgCol = collection(db, 'liveRooms', roomDoc.id, 'messages');
        const [cntSnap, msgSnap] = await Promise.all([
          getCountFromServer(msgCol).catch(() => null),
          getDocs(query(msgCol, limit(100))).catch(() => null),
        ]);
        const roomMsgCount = cntSnap?.data().count ?? msgSnap?.docs.length ?? 0;
        let roomBytes = 0;
        if (msgSnap) {
          for (const d of msgSnap.docs) {
            roomBytes += approxFirestoreDocBytes(d.id, d.data() as Record<string, unknown>);
          }
          sampledDocs += msgSnap.docs.length;
          if (roomMsgCount > msgSnap.docs.length && msgSnap.docs.length > 0) {
            isEstimated = true;
            roomBytes = Math.round((roomBytes / msgSnap.docs.length) * roomMsgCount);
          }
        }
        docCount += roomMsgCount;
        measuredBytes += roomBytes;
      }),
    );

    if (roomsSnap.docs.length >= 20) isEstimated = true;

    return {
      id: 'liveRoomMessages',
      label: 'Live Room Messages (public)',
      docCount,
      sampledDocs,
      measuredBytes,
      estimatedTotalBytes: measuredBytes,
      isEstimated,
    };
  } catch (err) {
    return {
      id: 'liveRoomMessages',
      label: 'Live Room Messages (public)',
      docCount: 0,
      sampledDocs: 0,
      measuredBytes: 0,
      estimatedTotalBytes: 0,
      isEstimated: false,
      error: err instanceof Error ? err.message.slice(0, 80) : 'Unavailable',
    };
  }
}

export function FirebaseStorageCard({
  db,
  isFirebaseConfigured,
}: {
  db: Firestore;
  isFirebaseConfigured: boolean;
}) {
  const [snapshot, setSnapshot] = useState<FirebaseStorageSnapshot | null>(null);
  const [loading, setLoading] = useState(false);

  const measure = useCallback(async () => {
    if (!isFirebaseConfigured) return;
    setLoading(true);
    try {
      const [users, userDirectory, chatGroups, liveRooms, analytics, liveMsgs] =
        await Promise.all([
          measureCollection(db, 'users', 'Users (profiles)'),
          measureCollection(db, 'userDirectory', 'User Directory'),
          measureCollection(db, 'chatGroups', 'Chat Groups'),
          measureCollection(db, 'liveRooms', 'Public Live Rooms'),
          measureCollection(db, 'analytics', 'Analytics Docs'),
          measurePublicLiveRoomMessages(db),
        ]);

      const collections = [users, userDirectory, chatGroups, liveRooms, liveMsgs, analytics];
      const totalDocs = collections.reduce((acc, c) => acc + c.docCount, 0);
      const totalEstimatedBytes = collections.reduce(
        (acc, c) => acc + c.estimatedTotalBytes,
        0,
      );

      setSnapshot({
        measuredAt: new Date().toISOString(),
        totalDocs,
        totalEstimatedBytes,
        limitBytes: FIRESTORE_SPARK_LIMIT_BYTES,
        collections,
      });
    } finally {
      setLoading(false);
    }
  }, [db, isFirebaseConfigured]);

  useEffect(() => {
    void measure();
  }, [measure]);

  const usedBytes = snapshot?.totalEstimatedBytes ?? 0;
  const limitBytes = snapshot?.limitBytes ?? FIRESTORE_SPARK_LIMIT_BYTES;
  const pctRaw = limitBytes > 0 ? (usedBytes / limitBytes) * 100 : 0;
  const pctDisplay = pctRaw < 0.01 && usedBytes > 0 ? '< 0.01%' : `${pctRaw.toFixed(2)}%`;
  const barPct = Math.min(100, usedBytes > 0 ? Math.max(1.5, pctRaw) : 0);

  return (
    <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Flame className="h-4.5 w-4.5 text-[#f59e0b]" aria-hidden="true" />
          <h2 className="text-base font-semibold text-[#F4F1F2]">
            Firebase Database Usage (1 GB Free Tier)
          </h2>
        </div>
        <button
          type="button"
          onClick={() => void measure()}
          disabled={loading || !isFirebaseConfigured}
          className="inline-flex min-h-[32px] items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#09090C] px-3 py-1 text-[11px] font-semibold text-[#F4F1F2] transition-colors hover:border-[#f59e0b]/45 disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3 w-3 text-[#f59e0b] ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          {loading ? 'Measuring…' : 'Recalculate'}
        </button>
      </div>

      {!isFirebaseConfigured ? (
        <p className="py-6 text-center text-xs text-[#A1A1AA]">
          Firebase is not configured in this environment.
        </p>
      ) : loading && !snapshot ? (
        <div className="flex items-center justify-center py-8 text-xs text-[#A1A1AA]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#f59e0b]" />
          Counting Firestore documents and payload sizes…
        </div>
      ) : snapshot ? (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-3">
              <p className="text-[11px] text-[#A1A1AA]">Est. Data Filled</p>
              <p className="mt-0.5 font-mono text-lg font-bold text-[#F4F1F2] tabular-nums">
                {formatBytes(usedBytes)}
              </p>
            </div>
            <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-3">
              <p className="text-[11px] text-[#A1A1AA]">% of 1 GB Quota</p>
              <p className="mt-0.5 font-mono text-lg font-bold text-[#f59e0b] tabular-nums">
                {pctDisplay}
              </p>
            </div>
            <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-3">
              <p className="text-[11px] text-[#A1A1AA]">Documents Found</p>
              <p className="mt-0.5 font-mono text-lg font-bold text-[#38bdf8] tabular-nums">
                {snapshot.totalDocs.toLocaleString()}
              </p>
            </div>
          </div>

          <svg
            viewBox="0 0 100 4"
            preserveAspectRatio="none"
            className="h-2 w-full overflow-hidden rounded-full"
          >
            <rect x="0" y="0" width="100" height="4" fill="rgba(255,255,255,0.06)" />
            <rect
              x="0"
              y="0"
              width={barPct}
              height="4"
              fill={pctRaw >= 80 ? '#ef4444' : '#f59e0b'}
            />
          </svg>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {snapshot.collections.map((col) => (
              <div
                key={col.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#09090C] px-3 py-2.5 text-[11px]"
              >
                <div className="min-w-0">
                  <p className="truncate font-semibold text-[#F4F1F2]">{col.label}</p>
                  <p className="text-[10px] text-[#A1A1AA]">
                    {col.error
                      ? `Blocked (${col.error})`
                      : `${col.docCount.toLocaleString()} docs${col.isEstimated ? ' (est.)' : ''}`}
                  </p>
                </div>
                <span className="shrink-0 font-mono text-[11px] font-semibold text-[#F4F1F2] tabular-nums">
                  {col.error ? '—' : formatBytes(col.estimatedTotalBytes)}
                </span>
              </div>
            ))}
          </div>

          <p className="text-[11px] leading-relaxed text-[#A1A1AA]">
            Measures serialized payload size across admin-readable Firestore collections (plus public live room messages). Private user subcollections (`playlists`, `likedTracks`, `listeningEvents`, private group chats) are excluded for user privacy; check Firebase Console → Usage for exact billed disk bytes.
          </p>
        </>
      ) : null}
    </div>
  );
}
