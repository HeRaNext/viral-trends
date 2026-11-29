"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ALL_SOURCES,
  COUNTRIES,
  COUNTRY_LABEL,
  SOURCE_META,
  buildRisingPhrases,
  buildYouTubeTopics,
  sortTrendItems,
  type Country,
  type SortMode,
  type SourceKey,
  type TrendsResult,
  type TrendItem,
} from "@/lib/trends";

const REFRESH_SECONDS = 60;

function timeAgo(iso: string | null): string {
  if (!iso) return "";
  const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function fmtClock(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString("en-GB", { hour12: false });
  } catch {
    return iso;
  }
}

const SOURCE_BADGE: Record<SourceKey, string> = {
  youtube: "bg-red-100 text-red-800",
  trendreport: "bg-rose-100 text-rose-800",
  "google-trends": "bg-blue-100 text-blue-800",
  "x-trends": "bg-zinc-200 text-zinc-800",
  "google-news": "bg-amber-100 text-amber-800",
  "hacker-news": "bg-orange-100 text-orange-800",
  bluesky: "bg-sky-100 text-sky-800",
  mastodon: "bg-violet-100 text-violet-800",
};

export default function Dashboard({ initial }: { initial: TrendsResult }) {
  const [data, setData] = useState<TrendsResult>(initial);
  const [country, setCountry] = useState<"ALL" | Country>("ALL");
  const [source, setSource] = useState<"ALL" | SourceKey>("ALL");
  const [sort, setSort] = useState<SortMode>("views");
  const [topicFilter, setTopicFilter] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(REFRESH_SECONDS);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetch("/api/trends", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as TrendsResult;
      setData(json);
      setError(null);
    } catch (e) {
      setError("Refresh failed — showing the last loaded data.");
    } finally {
      setRefreshing(false);
      setCountdown(REFRESH_SECONDS);
    }
  }, []);

  useEffect(() => {
    timerRef.current = setInterval(() => {
      setCountdown((c) => {
        if (c <= 1) {
          void refresh();
          return REFRESH_SECONDS;
        }
        return c - 1;
      });
    }, 1000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [refresh]);

  // Base set: country + source filters. Topics and rising phrases are
  // computed from this set, so they always match what is shown.
  const baseItems = useMemo(() => {
    return data.items.filter(
      (it) =>
        (country === "ALL" || it.country === country) &&
        (source === "ALL" || it.source === source),
    );
  }, [data.items, country, source]);

  const topics = useMemo(() => buildYouTubeTopics(baseItems), [baseItems]);
  const risingPhrases = useMemo(() => buildRisingPhrases(baseItems), [baseItems]);

  const activeTopic = topicFilter ? topics.find((t) => t.phrase === topicFilter) : undefined;

  const items = useMemo(() => {
    const list = activeTopic
      ? baseItems.filter((it) => activeTopic.videoIds.includes(it.id))
      : baseItems;
    return sortTrendItems(list, sort);
  }, [baseItems, activeTopic, sort]);

  const failedSources = (Object.keys(data.sources) as SourceKey[]).filter(
    (s) => !data.sources[s].ok && data.sources[s].error !== "skipped by filter",
  );
  const droppedTotal = (Object.values(data.sources) as { dropped24h?: number }[]).reduce(
    (s, st) => s + (st.dropped24h ?? 0),
    0,
  );

  return (
    <div>
      {/* Controls */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-zinc-300 overflow-hidden">
          {(["ALL", ...COUNTRIES] as const).map((c) => (
            <button
              key={c}
              onClick={() => setCountry(c)}
              className={`px-3 py-1.5 text-sm font-medium ${
                country === c ? "bg-zinc-900 text-white" : "bg-white text-zinc-700 hover:bg-zinc-100"
              }`}
            >
              {c === "ALL" ? "All" : COUNTRY_LABEL[c]}
            </button>
          ))}
        </div>
        {/* Sort: most viewed / most recent */}
        <div className="flex rounded-lg border border-zinc-300 overflow-hidden" role="group" aria-label="Sort items">
          {(
            [
              { key: "views", label: "সবচেয়ে বেশি ভিউ" },
              { key: "recent", label: "সবচেয়ে নতুন" },
            ] as const
          ).map((o) => (
            <button
              key={o.key}
              onClick={() => setSort(o.key)}
              aria-pressed={sort === o.key}
              className={`px-3 py-1.5 text-sm font-medium ${
                sort === o.key ? "bg-zinc-900 text-white" : "bg-white text-zinc-700 hover:bg-zinc-100"
              }`}
            >
              {o.label}
            </button>
          ))}
        </div>
        <button
          onClick={() => void refresh()}
          disabled={refreshing}
          className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50"
        >
          {refreshing ? "Refreshing…" : "Refresh now"}
        </button>
        <span className="ml-auto text-xs text-zinc-500">
          Updated {fmtClock(data.updatedAt)} · next refresh in {countdown}s
        </span>
      </div>

      {/* Source filter — one line of chips, horizontally scrollable on mobile.
          "Clear All" is active by default (all sources); clicking a source
          chip activates only that source. Single-select, same as the old
          dropdown. */}
      <div className="mt-2 flex gap-1.5 overflow-x-auto whitespace-nowrap pb-1" role="group" aria-label="Filter by source">
        <button
          type="button"
          onClick={() => setSource("ALL")}
          aria-pressed={source === "ALL"}
          className={`rounded-full px-3 py-1 text-xs font-medium shrink-0 ${
            source === "ALL"
              ? "bg-zinc-900 text-white"
              : "bg-white text-zinc-700 border border-zinc-300 hover:bg-zinc-100"
          }`}
        >
          Clear All
        </button>
        {ALL_SOURCES.map((s) => (
          <button
            type="button"
            key={s}
            onClick={() => setSource(s)}
            aria-pressed={source === s}
            className={`rounded-full px-3 py-1 text-xs font-medium shrink-0 ${
              source === s
                ? "bg-zinc-900 text-white"
                : "bg-white text-zinc-700 border border-zinc-300 hover:bg-zinc-100"
            }`}
          >
            {SOURCE_META[s].label}
          </button>
        ))}
      </div>

      {/* Source health */}
      <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
        {ALL_SOURCES.map((s) => {
          const st = data.sources[s];
          const dropped = st.dropped24h ?? 0;
          return (
            <span
              key={s}
              className={`rounded-full px-2 py-0.5 ${
                st.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
              }`}
              title={dropped > 0 ? `${dropped} older than 24h — hidden` : SOURCE_META[s].blurb}
            >
              {SOURCE_META[s].label}: {st.ok ? `${st.count} items` : "failed"}
            </span>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-zinc-500">
        Only the last 24 hours — anything older is hidden
        {droppedTotal > 0 ? ` (${droppedTotal} older items hidden this refresh)` : ""}. X and
        Bluesky lists are live “trending now” lists, shown without a time.
      </p>

      {error && (
        <p className="mt-3 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
          {error}
        </p>
      )}
      {failedSources.length > 0 && (
        <p className="mt-3 rounded-lg bg-zinc-100 border border-zinc-200 px-3 py-2 text-xs text-zinc-600">
          Some sources did not respond this time ({failedSources.map((s) => SOURCE_META[s].label).join(", ")}).
          The list below shows what did load; it will retry on the next refresh.
        </p>
      )}

      {/* Topics today — clustered from the day's YouTube trending videos.
          Tap a topic to see only its videos. */}
      {topics.length > 0 && (
        <section className="mt-6">
          <h2 className="text-base font-semibold text-zinc-900">Topics today</h2>
          <p className="text-xs text-zinc-500">
            Stories from today&apos;s YouTube trending videos — tap a topic to see its videos.
          </p>
          <ul className="mt-2 space-y-2">
            {topics.map((t) => (
              <li key={t.phrase}>
                <button
                  type="button"
                  onClick={() => setTopicFilter(topicFilter === t.phrase ? null : t.phrase)}
                  aria-pressed={topicFilter === t.phrase}
                  className={`block w-full text-left rounded-xl border p-3 ${
                    topicFilter === t.phrase
                      ? "border-zinc-900 bg-zinc-900 text-white"
                      : "border-zinc-200 bg-white hover:border-zinc-400"
                  }`}
                >
                  <span className="block font-semibold">{t.phrase}</span>
                  <span className={`mt-0.5 block text-xs ${topicFilter === t.phrase ? "text-zinc-300" : "text-zinc-500"}`}>
                    {t.videoCount} videos · {t.channelCount} channels ·{" "}
                    {t.viewsKnown > 0 ? `${t.totalViews.toLocaleString("en-US")} views` : "views not reported"}
                  </span>
                  <span className={`mt-1 block text-xs ${topicFilter === t.phrase ? "text-zinc-200" : "text-zinc-600"}`}>
                    Top video: {t.topVideo.title}
                    {t.topVideo.channel ? ` — ${t.topVideo.channel}` : ""}
                    {typeof t.topVideo.viewCount === "number" ? ` · ${t.topVideo.viewCount.toLocaleString("en-US")} views` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {topicFilter && (
            <button
              type="button"
              onClick={() => setTopicFilter(null)}
              className="mt-2 rounded-full border border-zinc-300 bg-white px-3 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100"
            >
              Show all topics
            </button>
          )}
        </section>
      )}

      {/* Rising phrases in today's trending video titles */}
      {risingPhrases.length > 0 && (
        <section className="mt-5">
          <h2 className="text-sm font-semibold text-zinc-900">Rising in video titles today</h2>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {risingPhrases.map((p) => (
              <span
                key={p.phrase}
                className="rounded-full bg-zinc-100 px-2.5 py-1 text-xs text-zinc-700"
              >
                {p.phrase} · {p.videoCount} videos
              </span>
            ))}
          </div>
        </section>
      )}

      {/* List */}
      {items.length === 0 ? (
        <p className="mt-8 text-center text-sm text-zinc-500">
          No items match this filter right now. Try another country or source.
        </p>
      ) : (
        <ul className="mt-4 space-y-2">
          {items.map((it: TrendItem) => (
            <li
              key={it.id}
              className="flex gap-3 rounded-xl border border-zinc-200 bg-white p-3 hover:border-zinc-400"
            >
              {it.thumbnail ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={it.thumbnail}
                  alt=""
                  loading="lazy"
                  className="w-20 h-[56px] sm:w-24 sm:h-[68px] rounded-lg object-cover shrink-0"
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="w-20 h-[56px] sm:w-24 sm:h-[68px] rounded-lg bg-zinc-100 text-zinc-400 flex items-center justify-center shrink-0 px-1 text-center text-[11px] font-medium leading-tight"
                >
                  {SOURCE_META[it.source].label}
                </div>
              )}
              <div className="min-w-0">
                <a
                  href={it.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block font-medium text-zinc-900 hover:underline break-words"
                >
                  {it.title}
                </a>
                {it.description && (
                  <p className="mt-0.5 text-xs text-zinc-500 line-clamp-2">{it.description}</p>
                )}
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                  <span className={`rounded-full px-2 py-0.5 font-medium ${SOURCE_BADGE[it.source]}`}>
                    {SOURCE_META[it.source].label}
                  </span>
                  <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600">
                    {COUNTRY_LABEL[it.country]}
                  </span>
                  {it.channel && <span className="text-zinc-600 font-medium">{it.channel}</span>}
                  {it.publisher && <span className="text-zinc-600">via {it.publisher}</span>}
                  {it.category && (
                    <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600">{it.category}</span>
                  )}
                  {it.trafficLabel && (
                    <span className="text-zinc-600 font-medium">{it.trafficLabel}</span>
                  )}
                  {it.publishedAt && <span className="text-zinc-400">{timeAgo(it.publishedAt)}</span>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <p className="mt-6 text-center text-xs text-zinc-400">
        {items.length} items shown · full data as JSON:{" "}
        <a href="/api/trends" target="_blank" rel="noopener noreferrer" className="underline">
          /api/trends
        </a>
      </p>
    </div>
  );
}
