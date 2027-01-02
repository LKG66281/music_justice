import { useState } from 'react';

function formatBytesToMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.00 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 0.01) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${mb.toFixed(2)} MB`;
}

export function StorageDonutGauge({
  usedBytes,
  limitBytes,
  tableSizes,
  totalRows,
  rpcAvailable,
  diagnosticMessage,
}: {
  usedBytes: number;
  limitBytes: number;
  tableSizes: {
    songs: number;
    playlists: number;
    playlist_items: number;
    user_playlists: number;
    youtube_quota_logs: number;
  };
  totalRows?: number;
  rpcAvailable: boolean;
  diagnosticMessage?: string | null;
}) {
  const safeLimit = Math.max(1, limitBytes || 524288000);
  const tables = [
    { label: 'songs', bytes: tableSizes.songs, color: '#e85d3f' },
    { label: 'playlist_items', bytes: tableSizes.playlist_items, color: '#10b981' },
    { label: 'playlists', bytes: tableSizes.playlists, color: '#38bdf8' },
    { label: 'user_playlists', bytes: tableSizes.user_playlists, color: '#f59e0b' },
    { label: 'youtube_quota_logs', bytes: tableSizes.youtube_quota_logs, color: '#a1a1aa' },
  ];
  const catalogTableBytes = tables.reduce((sum, t) => sum + Math.max(0, t.bytes || 0), 0);
  const systemOverheadBytes = Math.max(0, usedBytes - catalogTableBytes);
  const isCatalogEmpty = typeof totalRows === 'number' && totalRows === 0;

  // Show actual catalog fill % in the donut (never falsely blaming empty rows on Supabase system schemas)
  const displayBytes = isCatalogEmpty ? 0 : catalogTableBytes;
  const ratio = Math.max(0, Math.min(1, displayBytes / safeLimit));
  const pct =
    displayBytes <= 0 ? '0.0' : (ratio * 100).toFixed(ratio < 0.01 ? 2 : 1);
  const totalRatio = Math.max(0, Math.min(1, usedBytes / safeLimit));
  const totalPct = (totalRatio * 100).toFixed(totalRatio < 0.01 && usedBytes > 0 ? 2 : 1);
  const remainingBytes = Math.max(0, safeLimit - usedBytes);
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);
  const maxTableBytes = Math.max(1, ...tables.map((t) => t.bytes));

  return (
    <div className="space-y-4">
      <div className="flex flex-col items-center gap-5 sm:flex-row">
        <div className="relative flex h-36 w-36 shrink-0 items-center justify-center">
          <svg viewBox="0 0 130 130" className="h-36 w-36 -rotate-90" role="img" aria-label="Database storage usage">
            <circle
              cx="65"
              cy="65"
              r={radius}
              fill="none"
              stroke="rgba(255,255,255,0.08)"
              strokeWidth="12"
            />
            <circle
              cx="65"
              cy="65"
              r={radius}
              fill="none"
              stroke={ratio >= 0.85 ? '#f59e0b' : '#e85d3f'}
              strokeWidth="12"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
            <span className="font-mono text-xl font-bold text-[#F4F1F2] tabular-nums">{pct}%</span>
            <span className="text-[10px] text-[#A1A1AA]">
              {isCatalogEmpty ? 'catalog empty' : 'your data'}
            </span>
          </div>
        </div>

        <div className="grid flex-1 gap-2 sm:grid-cols-2">
          <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-3">
            <p className="text-[11px] text-[#A1A1AA]">Your Catalog Tables</p>
            <p className="mt-0.5 font-mono text-lg font-bold text-[#F4F1F2] tabular-nums">
              {rpcAvailable ? (isCatalogEmpty ? '0.00 MB' : formatBytesToMb(catalogTableBytes)) : '—'}
            </p>
            {rpcAvailable && isCatalogEmpty && catalogTableBytes > 0 && (
              <p className="text-[9px] text-[#71717A]">
                0 rows ({formatBytesToMb(catalogTableBytes)} empty index pages)
              </p>
            )}
          </div>
          <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-3">
            <p className="text-[11px] text-[#A1A1AA]">Total Postgres Disk</p>
            <p className="mt-0.5 font-mono text-lg font-bold text-[#38bdf8] tabular-nums">
              {rpcAvailable ? `${formatBytesToMb(usedBytes)}` : '—'}
            </p>
            {rpcAvailable && (
              <p className="text-[9px] text-[#71717A]">
                {totalPct}% · incl. {formatBytesToMb(systemOverheadBytes)} Supabase system
              </p>
            )}
          </div>
          <div className="rounded-xl border border-white/[0.06] bg-[#09090C] px-3 py-2 sm:col-span-2">
            <p className="text-[11px] text-[#A1A1AA]">
              {rpcAvailable
                ? `Remaining free tier: ${formatBytesToMb(remainingBytes)} · Supabase always reserves ~10–13 MB (~2–2.5%) for Postgres & built-in schemas (pg_trgm, auth, storage), so total disk never reaches 0%.`
                : diagnosticMessage || 'Supabase storage RPC unavailable.'}
            </p>
          </div>
        </div>
      </div>

      {rpcAvailable && (
        <div className="space-y-2 border-t border-white/[0.08] pt-3">
          {tables.map((t) => {
            const barWidth = Math.max(2, Math.round((t.bytes / maxTableBytes) * 100));
            return (
              <div key={t.label} className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-mono text-[#F4F1F2]">{t.label}</span>
                  <span className="font-mono text-[#A1A1AA] tabular-nums">{formatBytesToMb(t.bytes)}</span>
                </div>
                <svg viewBox="0 0 100 4" preserveAspectRatio="none" className="h-1.5 w-full overflow-hidden rounded-full">
                  <rect x="0" y="0" width="100" height="4" fill="rgba(255,255,255,0.06)" />
                  <rect x="0" y="0" width={t.bytes > 0 ? barWidth : 0} height="4" fill={t.color} />
                </svg>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function CatalogGrowthChart({
  data,
}: {
  data: Array<{ date: string; songs: number; playlists: number; items: number }>;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const maxVal = Math.max(
    1,
    ...data.flatMap((d) => [d.songs, d.playlists, d.items])
  );
  const width = 560;
  const height = 180;
  const padL = 28;
  const padB = 26;
  const padT = 14;
  const chartW = width - padL - 10;
  const chartH = height - padB - padT;
  const groupW = chartW / Math.max(1, data.length);
  const barW = Math.max(3, Math.min(8, groupW / 3.8));
  const hovered = hoverIdx !== null ? data[hoverIdx] : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-3 text-[#A1A1AA]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-sm bg-[#e85d3f]" />
            Songs
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-sm bg-[#38bdf8]" />
            Playlists
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-sm bg-[#10b981]" />
            Junction Arrows
          </span>
        </div>
        <span className="font-mono text-[#F4F1F2] tabular-nums">
          {hovered
            ? `${hovered.date.slice(5)}: ${hovered.songs} songs · ${hovered.playlists} playlists · ${hovered.items} arrows`
            : 'Hover bars for daily details'}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-44 w-full select-none"
        role="img"
        aria-label="Catalog growth over the last 14 days"
      >
        {[0, 0.5, 1].map((step) => {
          const y = padT + chartH * (1 - step);
          return (
            <g key={step}>
              <line x1={padL} y1={y} x2={width - 10} y2={y} stroke="rgba(255,255,255,0.06)" strokeDasharray="2 3" />
              <text x={padL - 4} y={y + 3} textAnchor="end" fontSize="9" fill="#71717A" fontFamily="monospace">
                {Math.round(maxVal * step)}
              </text>
            </g>
          );
        })}

        {data.map((d, i) => {
          const xBase = padL + i * groupW + (groupW - barW * 3 - 2) / 2;
          const hSongs = Math.round((d.songs / maxVal) * chartH);
          const hPl = Math.round((d.playlists / maxVal) * chartH);
          const hItems = Math.round((d.items / maxVal) * chartH);
          const isHovered = hoverIdx === i;

          return (
            <g
              key={d.date}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
              className="cursor-pointer"
            >
              <rect
                x={padL + i * groupW}
                y={padT}
                width={groupW}
                height={chartH}
                fill={isHovered ? 'rgba(255,255,255,0.04)' : 'transparent'}
              />
              <rect x={xBase} y={padT + chartH - hSongs} width={barW} height={hSongs} rx="1" fill="#e85d3f" />
              <rect x={xBase + barW + 1} y={padT + chartH - hPl} width={barW} height={hPl} rx="1" fill="#38bdf8" />
              <rect x={xBase + barW * 2 + 2} y={padT + chartH - hItems} width={barW} height={hItems} rx="1" fill="#10b981" />
              {(i % 2 === 0 || i === data.length - 1) && (
                <text
                  x={padL + i * groupW + groupW / 2}
                  y={height - 8}
                  textAnchor="middle"
                  fontSize="9"
                  fill={isHovered ? '#F4F1F2' : '#71717A'}
                  fontFamily="monospace"
                >
                  {d.date.slice(5)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function YouTubeQuotaChart({
  quotaDaily,
  dailyLimit = 10000,
}: {
  quotaDaily: Array<{ day_utc: string; bucket: string; units: number }>;
  dailyLimit?: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  // Build 14-day window
  const days: Array<{
    day: string;
    search: number;
    playlistItems: number;
    videos: number;
    playlists: number;
    total: number;
  }> = [];
  const map = new Map<string, (typeof days)[number]>();
  for (let i = 13; i >= 0; i -= 1) {
    const key = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
    const entry = { day: key, search: 0, playlistItems: 0, videos: 0, playlists: 0, total: 0 };
    days.push(entry);
    map.set(key, entry);
  }
  for (const row of quotaDaily) {
    const target = map.get(row.day_utc);
    if (!target) continue;
    if (row.bucket === 'search.list') target.search += row.units;
    else if (row.bucket === 'playlistItems.list') target.playlistItems += row.units;
    else if (row.bucket === 'videos.list') target.videos += row.units;
    else if (row.bucket === 'playlists.list') target.playlists += row.units;
    else if (row.bucket === 'total') target.total = Math.max(target.total, row.units);
  }
  for (const d of days) {
    const sum = d.search + d.playlistItems + d.videos + d.playlists;
    if (d.total < sum) d.total = sum;
  }

  const maxVal = Math.max(100, ...days.map((d) => d.total));
  const width = 560;
  const height = 175;
  const padL = 36;
  const padB = 26;
  const padT = 14;
  const chartW = width - padL - 10;
  const chartH = height - padB - padT;
  const groupW = chartW / Math.max(1, days.length);
  const barW = Math.max(8, Math.min(20, groupW * 0.65));
  const hovered = hoverIdx !== null ? days[hoverIdx] : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-3 text-[#A1A1AA]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-sm bg-[#e85d3f]" />
            search.list
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-sm bg-[#38bdf8]" />
            playlistItems.list
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-sm bg-[#10b981]" />
            videos.list
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-sm bg-[#f59e0b]" />
            playlists.list
          </span>
        </div>
        <span className="font-mono text-[#F4F1F2] tabular-nums">
          {hovered
            ? `${hovered.day.slice(5)}: ${hovered.total.toLocaleString()} / ${dailyLimit.toLocaleString()} u`
            : 'Hover bars for unit breakdown'}
        </span>
      </div>

      <svg viewBox={`0 0 ${width} ${height}`} className="h-44 w-full select-none" role="img" aria-label="YouTube API quota usage over 14 days">
        {[0, 0.5, 1].map((step) => {
          const y = padT + chartH * (1 - step);
          return (
            <g key={step}>
              <line x1={padL} y1={y} x2={width - 10} y2={y} stroke="rgba(255,255,255,0.06)" strokeDasharray="2 3" />
              <text x={padL - 4} y={y + 3} textAnchor="end" fontSize="9" fill="#71717A" fontFamily="monospace">
                {Math.round(maxVal * step)}
              </text>
            </g>
          );
        })}

        {days.map((d, i) => {
          const x = padL + i * groupW + (groupW - barW) / 2;
          const hSearch = Math.round((d.search / maxVal) * chartH);
          const hPlItems = Math.round((d.playlistItems / maxVal) * chartH);
          const hVideos = Math.round((d.videos / maxVal) * chartH);
          const hPl = Math.round((d.playlists / maxVal) * chartH);
          const isHovered = hoverIdx === i;

          let cursorY = padT + chartH;
          const ySearch = (cursorY -= hSearch);
          const yPlItems = (cursorY -= hPlItems);
          const yVideos = (cursorY -= hVideos);
          const yPl = (cursorY -= hPl);

          return (
            <g
              key={d.day}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
              className="cursor-pointer"
            >
              <rect
                x={padL + i * groupW}
                y={padT}
                width={groupW}
                height={chartH}
                fill={isHovered ? 'rgba(255,255,255,0.04)' : 'transparent'}
              />
              {hSearch > 0 && <rect x={x} y={ySearch} width={barW} height={hSearch} fill="#e85d3f" />}
              {hPlItems > 0 && <rect x={x} y={yPlItems} width={barW} height={hPlItems} fill="#38bdf8" />}
              {hVideos > 0 && <rect x={x} y={yVideos} width={barW} height={hVideos} fill="#10b981" />}
              {hPl > 0 && <rect x={x} y={yPl} width={barW} height={hPl} fill="#f59e0b" />}
              {(i % 2 === 0 || i === days.length - 1) && (
                <text
                  x={padL + i * groupW + groupW / 2}
                  y={height - 8}
                  textAnchor="middle"
                  fontSize="9"
                  fill={isHovered ? '#F4F1F2' : '#71717A'}
                  fontFamily="monospace"
                >
                  {d.day.slice(5)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function HorizontalBarChart({
  items,
  accentColor = '#e85d3f',
  emptyText = 'No distribution data yet.',
  unitLabel = '',
}: {
  items: Array<{ label: string; value: number; color?: string }>;
  accentColor?: string;
  emptyText?: string;
  unitLabel?: string;
}) {
  if (items.length === 0) {
    return <p className="py-4 text-center text-xs text-[#A1A1AA]">{emptyText}</p>;
  }
  const maxVal = Math.max(1, ...items.map((it) => it.value));

  return (
    <div className="space-y-2.5">
      {items.map((item) => {
        const pct = item.value > 0 ? Math.max(3, Math.round((item.value / maxVal) * 100)) : 0;
        return (
          <div key={item.label} className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate font-medium capitalize text-[#F4F1F2]">
                {item.label.replace(/_/g, ' ')}
              </span>
              <span className="shrink-0 font-mono text-[11px] text-[#A1A1AA] tabular-nums">
                {item.value.toLocaleString()}
                {unitLabel ? ` ${unitLabel}` : ''}
              </span>
            </div>
            <svg viewBox="0 0 100 4" preserveAspectRatio="none" className="h-2 w-full overflow-hidden rounded-full">
              <rect x="0" y="0" width="100" height="4" fill="rgba(255,255,255,0.06)" />
              <rect x="0" y="0" width={pct} height="4" fill={item.color || accentColor} />
            </svg>
          </div>
        );
      })}
    </div>
  );
}

export function SessionActivityChart({
  dailySeries,
}: {
  dailySeries: Array<{ date: string; dau: number; plays: number; listenMinutes: number }>;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const maxPlays = Math.max(1, ...dailySeries.map((d) => d.plays));
  const width = 560;
  const height = 140;
  const padL = 28;
  const padB = 24;
  const padT = 12;
  const chartW = width - padL - 10;
  const chartH = height - padB - padT;
  const groupW = chartW / Math.max(1, dailySeries.length);
  const barW = Math.max(14, Math.min(34, groupW * 0.55));
  const hovered = hoverIdx !== null ? dailySeries[hoverIdx] : null;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-[#A1A1AA]">7-Day Plays &amp; Active Listeners</span>
        <span className="font-mono text-[#F4F1F2] tabular-nums">
          {hovered
            ? `${hovered.date.slice(5)}: ${hovered.plays} plays · ${hovered.dau} DAU · ${hovered.listenMinutes}m`
            : 'Hover bar to inspect day'}
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="h-36 w-full select-none" role="img" aria-label="7-day playback activity">
        {[0, 1].map((step) => {
          const y = padT + chartH * (1 - step);
          return (
            <line key={step} x1={padL} y1={y} x2={width - 10} y2={y} stroke="rgba(255,255,255,0.06)" />
          );
        })}
        {dailySeries.map((d, i) => {
          const x = padL + i * groupW + (groupW - barW) / 2;
          const h = Math.round((d.plays / maxPlays) * chartH);
          const active = hoverIdx === i;
          return (
            <g
              key={d.date}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
              className="cursor-pointer"
            >
              <rect
                x={x}
                y={padT + chartH - h}
                width={barW}
                height={h}
                rx="3"
                fill={active ? '#e85d3f' : 'rgba(232,93,63,0.65)'}
              />
              <text
                x={padL + i * groupW + groupW / 2}
                y={height - 7}
                textAnchor="middle"
                fontSize="9"
                fill={active ? '#F4F1F2' : '#71717A'}
                fontFamily="monospace"
              >
                {d.date.slice(5)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
