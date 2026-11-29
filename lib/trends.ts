// Viral Trends — server-side trending-data aggregation.
// No API keys, no logins, no paid services. Every source below is a free
// public feed/API/page. Each fetcher never throws: on any failure it returns
// [] and the failure is recorded in the per-source status, so one dead source
// can never take the page down.
//
// 24-HOUR RULE (owner's order): the feed shows only what went viral in the
// last 24 hours. Any item whose KNOWN publish time is older than 24h is
// dropped (counted in sources[].dropped24h). Exceptions — lists that are
// live by construction: X via trends24.in ("trending topics and hashtags
// today"), Bluesky's trending-topics API (computed live), and YouTube's
// trending chart itself (a video on today's chart IS viral right now; the
// chart endpoint's `published` is the list snapshot time, not the video's
// date — verified — so real dates come from the per-video endpoint, are
// shown on the item, and do not drop videos). Wikipedia was dropped
// entirely (owner's order): its Pageviews data lags ~2 days by design, so
// it can never be 24h-fresh.
//
// YouTube view counts: the Invidious trending endpoint returns viewCount 0
// for most videos (verified live: 2 of 38 had a real count), so each video
// is enriched with one call to Invidious's per-video endpoint, which
// returns the real viewCount (verified: 35 of 38 in a 10-worker test) AND
// the real publish date. The trending endpoint's own `published` /
// `publishedText` are NOT the video's publish date — every item in a
// region shares the same value, "0 seconds ago" (verified live) — so they
// are never used. The real publish date (from the detail endpoint) is
// shown on the item, but the 24h rule does NOT drop YouTube videos: the
// trending chart itself is a live list, so a video on it IS viral right
// now, however old the upload is. No numbers are ever invented: a video
// whose count cannot be fetched simply shows no view count.

import { XMLParser } from "fast-xml-parser";

export type Country = "US" | "GB" | "AU";
export type SourceKey =
  | "youtube"
  | "trendreport"
  | "google-trends"
  | "x-trends"
  | "google-news"
  | "hacker-news"
  | "bluesky"
  | "mastodon";

export interface TrendItem {
  id: string;
  title: string;
  url: string;
  source: SourceKey;
  country: Country;
  publishedAt: string | null;
  trafficLabel?: string;
  thumbnail?: string;
  /** Real view count, YouTube only (Invidious per-video endpoint). Never invented. */
  viewCount?: number;
  /** YouTube only: channel/author name. */
  channel?: string;
  /** TrendReport stories only: how many channels cover the story. */
  channelCount?: number;
  /** TrendReport stories only: niche, e.g. "Film and TV". */
  category?: string;
  /** One-line context where the source provides it (Bluesky topic description,
      Mastodon link description, Google Trends' top related headline). */
  description?: string;
  /** Google News only: publisher name, e.g. "POLITICO.eu". */
  publisher?: string;
}

export interface SourceStatus {
  ok: boolean;
  count: number;
  ms: number;
  error?: string;
  /** Items dropped by the 24-hour rule (known publish time older than 24h). */
  dropped24h?: number;
}

/** One topic/story clustered from the day's YouTube trending videos. */
export interface YouTubeTopic {
  phrase: string;
  videoCount: number;
  channelCount: number;
  /** Sum of the view counts we actually know (see viewsKnown). */
  totalViews: number;
  viewsKnown: number;
  topVideo: {
    id: string;
    title: string;
    url: string;
    channel?: string;
    viewCount?: number;
  };
  videoIds: string[];
}

/** A phrase exploding in today's trending video titles (raw count of videos
    whose title contains it). No "x vs average" multiple is shown — we keep
    no history, so a baseline multiple would be invented. */
export interface RisingPhrase {
  phrase: string;
  videoCount: number;
}

export interface TrendsResult {
  updatedAt: string;
  countries: Country[];
  items: TrendItem[];
  sources: Record<SourceKey, SourceStatus>;
  topics: YouTubeTopic[];
  risingPhrases: RisingPhrase[];
}

export const COUNTRIES: Country[] = ["US", "GB", "AU"];

export const COUNTRY_LABEL: Record<Country, string> = {
  US: "USA",
  GB: "UK",
  AU: "Australia",
};

export const SOURCE_META: Record<SourceKey, { label: string; blurb: string }> = {
  youtube: { label: "YouTube", blurb: "Trending videos on YouTube" },
  trendreport: { label: "TrendReport Stories", blurb: "YouTube stories tracked by TrendReport" },
  "google-trends": { label: "Google Trends", blurb: "Trending Google searches" },
  "x-trends": { label: "X / Twitter", blurb: "Trending topics on X" },
  "google-news": { label: "Google News", blurb: "Top stories right now" },
  "hacker-news": { label: "Hacker News", blurb: "Top stories on Hacker News" },
  bluesky: { label: "Bluesky", blurb: "Trending topics on Bluesky" },
  mastodon: { label: "Mastodon", blurb: "Trending links on Mastodon" },
};

export const ALL_SOURCES: SourceKey[] = [
  "youtube",
  "trendreport",
  "google-trends",
  "x-trends",
  "google-news",
  "hacker-news",
  "bluesky",
  "mastodon",
];

// Order items are presented in: YouTube first (closest to Be's video-topic
// need), then search trends, then X, news, Hacker News, Bluesky, Mastodon.
const SOURCE_PRIORITY: SourceKey[] = [
  "youtube",
  "trendreport",
  "google-trends",
  "x-trends",
  "google-news",
  "hacker-news",
  "bluesky",
  "mastodon",
];

// Sources with no per-item timestamp whose list is itself a live
// "trending now / today" list — their items are current by construction and
// are shown without a time label instead of being dropped as "undated".
const LIVE_LIST_SOURCES: SourceKey[] = ["x-trends", "bluesky"];

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const FETCH_TIMEOUT_MS = 12_000;
const DETAIL_TIMEOUT_MS = 10_000;
const DETAIL_CONCURRENCY = 8; // the Invidious instance slows / drops requests under a burst

/** The feed only shows the last 24 hours. */
const WINDOW_24H_MS = 24 * 60 * 60 * 1000;

async function fetchText(url: string, headers?: Record<string, string>): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "*/*", ...(headers ?? {}) },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    // Never cache upstream responses in Next's fetch cache — we run our own
    // 30-minute cache in getTrends().
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fetchJson<T>(url: string, timeoutMs: number = FETCH_TIMEOUT_MS): Promise<T> {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function normTitle(t: string): string {
  return t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// 24-hour window. An item passes when its known publish time is within the
// last 24h (5 minutes of future tolerance for clock skew), or when it has no
// timestamp but comes from a live "trending now / today" list.
// ---------------------------------------------------------------------------
function within24h(item: TrendItem, source: SourceKey, now: number): boolean {
  if (!item.publishedAt) return LIVE_LIST_SOURCES.includes(source);
  const t = new Date(item.publishedAt).getTime();
  if (Number.isNaN(t)) return false;
  return t >= now - WINDOW_24H_MS && t <= now + 5 * 60 * 1000;
}

// ---------------------------------------------------------------------------
// Sorting. "Most viewed": items with a real view count first (highest first);
// items without a count keep their relative order after them. "Most recent":
// newest publish time first; items without a time keep their relative order
// after the dated ones. Default: the source-priority order below.
// ---------------------------------------------------------------------------
export type SortMode = "default" | "views" | "recent";

export function sortTrendItems(items: TrendItem[], mode: SortMode): TrendItem[] {
  if (mode === "views") {
    return [...items].sort((a, b) => {
      const av = typeof a.viewCount === "number" ? a.viewCount : -1;
      const bv = typeof b.viewCount === "number" ? b.viewCount : -1;
      return bv - av; // stable sort keeps the old order among equal items
    });
  }
  if (mode === "recent") {
    return [...items].sort((a, b) => {
      const at = a.publishedAt ? new Date(a.publishedAt).getTime() : -1;
      const bt = b.publishedAt ? new Date(b.publishedAt).getTime() : -1;
      return bt - at;
    });
  }
  return items;
}

// ---------------------------------------------------------------------------
// Topic grouping + rising phrases, built from the day's YouTube trending
// titles. Titles are reduced to significant words, 2–3 word phrases are
// counted across videos, and each video joins its best-matching phrase
// (most videos, then longest phrase). No history is kept, so no growth
// multiple is computed — a phrase's count is simply how many of today's
// trending videos carry it in the title.
// ---------------------------------------------------------------------------
const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with", "by",
  "at", "from", "is", "are", "was", "were", "be", "been", "it", "its", "this",
  "that", "these", "those", "as", "vs", "new", "video", "official", "live",
  "full", "watch", "now", "today", "hd", "4k", "part", "ep", "episode",
  "season", "trailer", "teaser", "clip", "shorts", "short", "ft", "feat",
  "de", "la", "el", "en", "los", "las", "con", "por", "un", "una", "del",
  "some", "more", "most", "much", "many", "just", "get", "got", "make",
]);

function titleWords(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

function titleCasePhrase(phrase: string): string {
  return phrase
    .split(" ")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function phrasesOf(title: string): Set<string> {
  const words = titleWords(title);
  const out = new Set<string>();
  for (let n = 2; n <= 3; n++) {
    for (let i = 0; i + n <= words.length; i++) {
      const ph = words.slice(i, i + n).join(" ");
      if (/[a-z]/.test(ph)) out.add(ph);
    }
  }
  return out;
}

function phraseVideoCounts(items: TrendItem[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const it of items) {
    for (const ph of phrasesOf(it.title)) {
      if (!map.has(ph)) map.set(ph, new Set());
      map.get(ph)!.add(it.id);
    }
  }
  return map;
}

export function buildYouTubeTopics(items: TrendItem[]): YouTubeTopic[] {
  const yt = items.filter((it) => it.source === "youtube");
  if (yt.length < 2) return [];
  const counts = phraseVideoCounts(yt);
  const byId = new Map(yt.map((v) => [v.id, v]));
  const assignment = new Map<string, string>(); // videoId -> phrase
  for (const v of yt) {
    let best: string | null = null;
    let bestCount = 0;
    let bestLen = 0;
    for (const ph of phrasesOf(v.title)) {
      const c = counts.get(ph)?.size ?? 0;
      if (c < 2) continue;
      const len = ph.split(" ").length;
      if (c > bestCount || (c === bestCount && len > bestLen)) {
        best = ph;
        bestCount = c;
        bestLen = len;
      }
    }
    if (best) assignment.set(v.id, best);
  }
  const groups = new Map<string, TrendItem[]>();
  for (const [vid, ph] of assignment) {
    if (!groups.has(ph)) groups.set(ph, []);
    groups.get(ph)!.push(byId.get(vid)!);
  }
  const topics: YouTubeTopic[] = [...groups.entries()]
    .filter(([, vids]) => vids.length >= 2)
    .map(([phrase, vids]) => {
    const channels = new Set(vids.map((v) => v.channel).filter(Boolean));
    const known = vids.filter((v) => typeof v.viewCount === "number");
    const totalViews = known.reduce((s, v) => s + (v.viewCount ?? 0), 0);
    const top = [...vids].sort((a, b) => (b.viewCount ?? -1) - (a.viewCount ?? -1))[0];
    return {
      phrase: titleCasePhrase(phrase),
      videoCount: vids.length,
      channelCount: channels.size,
      totalViews,
      viewsKnown: known.length,
      topVideo: {
        id: top.id,
        title: top.title,
        url: top.url,
        channel: top.channel,
        viewCount: top.viewCount,
      },
      videoIds: vids.map((v) => v.id),
    };
  });
  // Stories covered by more channels first, then by total views.
  topics.sort((a, b) => b.channelCount - a.channelCount || b.totalViews - a.totalViews || b.videoCount - a.videoCount);
  return topics.slice(0, 8);
}

export function buildRisingPhrases(items: TrendItem[]): RisingPhrase[] {
  const yt = items.filter((it) => it.source === "youtube");
  const counts = phraseVideoCounts(yt);
  return [...counts.entries()]
    .filter(([, ids]) => ids.size >= 2)
    .map(([phrase, ids]) => ({ phrase: titleCasePhrase(phrase), videoCount: ids.size }))
    .sort((a, b) => b.videoCount - a.videoCount || b.phrase.split(" ").length - a.phrase.split(" ").length)
    .slice(0, 8);
}

// ---------------------------------------------------------------------------
// Source 1 — Google Trends "Trending now" RSS (public feed, no key).
// NOTE: the old daily URL (.../trendingsearches/daily/rss) is RETIRED and
// returns 404 (confirmed Nov 2026). The live one is /trending/rss?geo=XX.
// ---------------------------------------------------------------------------
const xmlParser = new XMLParser();

interface RssItem {
  title?: string;
  link?: string;
  pubDate?: string;
  source?: string;
  [key: string]: unknown;
}

function parseRss(xml: string): RssItem[] {
  const doc = xmlParser.parse(xml) as { rss?: { channel?: { item?: RssItem | RssItem[] } } };
  const raw = doc?.rss?.channel?.item;
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

interface FetchResult {
  items: TrendItem[];
  dropped24h?: number;
}

async function fetchGoogleTrends(geo: Country): Promise<FetchResult> {
  const xml = await fetchText(`https://trends.google.com/trending/rss?geo=${geo}`);
  const items = parseRss(xml).slice(0, 20);
  return {
    items: items
      .filter((it) => it.title && it.link)
      .map((it, i) => {
        const traffic = typeof it["ht:approx_traffic"] === "string" ? it["ht:approx_traffic"] : "";
        // The feed's first related headline is the only context it gives.
        const newsRaw = it["ht:news_item"];
        const firstNews = Array.isArray(newsRaw) ? newsRaw[0] : (newsRaw as Record<string, unknown> | undefined);
        const newsTitle =
          firstNews && typeof firstNews["ht:news_item_title"] === "string"
            ? decodeEntities(firstNews["ht:news_item_title"] as string)
            : undefined;
        return {
          id: `google-trends-${geo}-${i}`,
          title: decodeEntities(String(it.title)),
          url: String(it.link),
          source: "google-trends" as const,
          country: geo,
          publishedAt: it.pubDate ? new Date(String(it.pubDate)).toISOString() : null,
          trafficLabel: traffic ? `${traffic} searches` : undefined,
          description: newsTitle,
        };
      }),
  };
}

// ---------------------------------------------------------------------------
// Source 2 — YouTube trending, via the public Invidious API.
// Invidious is an open-source YouTube front-end; its /api/v1/trending
// endpoint takes a region and needs no key. We use the one healthy public
// instance that exposes the API (api.invidious.io/instances.json lists only
// one api:true instance as of Nov 2026). If it goes down, this source
// degrades to empty — the page keeps working on the others.
//
// The trending endpoint returns viewCount 0 for most videos, so each
// video is enriched with one call to the per-video endpoint
// (/api/v1/videos/{id}), which returns the real viewCount AND the real
// publish date. The detail calls run in small batches: the instance slows
// and drops requests when 30+ arrive at once (verified: 36 parallel calls
// returned 1–5 view counts; a 10-worker test returned 35 of 38).
// The 24h filter does NOT run here: the trending endpoint's `published`
// is the list snapshot time, not the video's date, and the chart itself is
// the freshness signal (see the aggregation loop below).
// ---------------------------------------------------------------------------
const INVIDIOUS_BASE = "https://yt.chocolatemoo53.com";

interface InvidiousVideo {
  title?: string;
  videoId?: string;
  author?: string;
  viewCount?: number;
  published?: number;
  videoThumbnails?: { url: string; width: number; quality: string }[];
}

interface InvidiousVideoDetail {
  viewCount?: number;
  published?: number;
  author?: string;
}

async function fetchVideoDetails(
  videoIds: string[],
): Promise<Map<string, InvidiousVideoDetail>> {
  const out = new Map<string, InvidiousVideoDetail>();
  for (let i = 0; i < videoIds.length; i += DETAIL_CONCURRENCY) {
    const chunk = videoIds.slice(i, i + DETAIL_CONCURRENCY);
    const settled = await Promise.allSettled(
      chunk.map(async (id) => {
        const d = await fetchJson<InvidiousVideoDetail>(
          `${INVIDIOUS_BASE}/api/v1/videos/${id}`,
          DETAIL_TIMEOUT_MS,
        );
        return { id, d };
      }),
    );
    for (const r of settled) {
      if (r.status === "fulfilled") out.set(r.value.id, r.value.d);
    }
  }
  return out;
}

async function fetchYouTubeTrending(region: Country): Promise<FetchResult> {
  const videos = await fetchJson<InvidiousVideo[]>(
    `${INVIDIOUS_BASE}/api/v1/trending?region=${region}`,
  );
  const raw = (Array.isArray(videos) ? videos : [])
    .filter((v) => v.title && v.videoId)
    .slice(0, 20);
  const details = await fetchVideoDetails(raw.map((v) => v.videoId!));
  const items: TrendItem[] = raw.map((v, i) => {
    const thumb = v.videoThumbnails?.find((t) => t.width >= 300 && t.width <= 400)
      ?? v.videoThumbnails?.[0];
    const detail = details.get(v.videoId!);
    const viewCount =
      typeof v.viewCount === "number" && v.viewCount > 0
        ? v.viewCount
        : typeof detail?.viewCount === "number" && detail.viewCount > 0
          ? detail.viewCount
          : undefined;
    // Real publish date comes only from the detail endpoint; the trending
    // endpoint's `published` is the list snapshot time ("0 seconds ago"
    // for every item) and is never used. Unknown date stays null — no
    // fake "just now" label.
    const published =
      typeof detail?.published === "number" && detail.published > 0
        ? detail.published
        : undefined;
    return {
      id: `youtube-${region}-${i}`,
      title: String(v.title),
      url: `https://www.youtube.com/watch?v=${v.videoId}`,
      source: "youtube" as const,
      country: region,
      publishedAt: published ? new Date(published * 1000).toISOString() : null,
      trafficLabel: viewCount ? `${formatCompact(viewCount)} views` : undefined,
      thumbnail: thumb?.url,
      viewCount,
      channel: v.author ?? detail?.author,
    };
  });
  return { items, dropped24h: 0 };
}

// ---------------------------------------------------------------------------
// Source 2b — TrendReport stories (public RSS feed, no key).
// https://trendreport.com/trends/stories/feed/ — ~50 story items, each with
// title, link, a description like "336 channels, 230,939,799 views. Film
// and TV", and a pubDate (one daily batch, 09:00 UTC). Channels + views +
// niche are parsed out of the description text.
// BOT-CHECK WARNING: the site's bot check answers HTTP 429 to generic
// browser UAs and 403 to curl from datacenter IPs — but it answers HTTP 200
// to a descriptive bot UA (verified 2026-11-30). So this fetcher sends
// "ViralTrends/1.0 (...)" instead of the generic UA (same trick as the
// Wikipedia Pageimages call). If it ever blocks us again, this fetcher
// fails like any other source: its section goes empty, the rest keeps
// working, and the 30-minute cache means we only try once per window.
// ---------------------------------------------------------------------------
const TRENDREPORT_UA = "ViralTrends/1.0 (https://vt24s.vercel.app/)";

async function fetchTrendReport(): Promise<FetchResult> {
  const xml = await fetchText("https://trendreport.com/trends/stories/feed/", {
    "User-Agent": TRENDREPORT_UA,
    Accept: "application/rss+xml, application/xml, text/xml, */*",
  });
  const items = parseRss(xml).slice(0, 50);
  return {
    items: items
      .filter((it) => it.title && it.link)
      .map((it, i) => {
        const desc = typeof it.description === "string" ? it.description : "";
        const m = desc.match(/^\s*([\d,]+)\s*channels?,\s*([\d,]+)\s*views\.?\s*(.*)$/i);
        const channelCount = m ? parseInt(m[1].replace(/,/g, ""), 10) : undefined;
        const views = m ? parseInt(m[2].replace(/,/g, ""), 10) : undefined;
        const niche = m && m[3] ? decodeEntities(m[3].trim()) : undefined;
        return {
          id: `trendreport-US-${i}`,
          title: decodeEntities(String(it.title)),
          url: String(it.link),
          source: "trendreport" as const,
          country: "US" as const,
          publishedAt: it.pubDate ? new Date(String(it.pubDate)).toISOString() : null,
          trafficLabel:
            channelCount && views
              ? `${channelCount} channels · ${formatCompact(views)} views`
              : undefined,
          viewCount: views,
          channelCount,
          category: niche,
        };
      }),
  };
}

// ---------------------------------------------------------------------------
// Source 3 — Google News "Top stories" RSS (public feed, no key).
// Top stories are the highest-traffic news right now — viral news counts
// (Be: "news or anything, if it is viral it comes").
// ---------------------------------------------------------------------------
const NEWS_PARAMS: Record<Country, string> = {
  US: "hl=en-US&gl=US&ceid=US:en",
  GB: "hl=en-GB&gl=GB&ceid=GB:en",
  AU: "hl=en-AU&gl=AU&ceid=AU:en",
};

async function fetchGoogleNews(geo: Country): Promise<FetchResult> {
  const xml = await fetchText(`https://news.google.com/rss?${NEWS_PARAMS[geo]}`);
  const items = parseRss(xml).slice(0, 15);
  return {
    items: items
      .filter((it) => it.title && it.link)
      .map((it, i) => ({
        id: `google-news-${geo}-${i}`,
        title: decodeEntities(String(it.title)),
        url: String(it.link),
        source: "google-news" as const,
        country: geo,
        publishedAt: it.pubDate ? new Date(String(it.pubDate)).toISOString() : null,
        publisher: typeof it.source === "string" ? it.source : undefined,
      })),
  };
}

// ---------------------------------------------------------------------------
// Source 4 — X / Twitter trends, via trends24.in (public page, scraped with
// Be's explicit permission). The page lists trends as plain HTML links with
// class "trend-link". No login, no key. Links go to X search for the topic.
// DIAGNOSIS (2026-11-30): the page is alive from this VM — HTTP 200 on all
// three country pages, and the exact production regex matches its anchors —
// so the source itself is healthy; the owner's "X items not coming through"
// could not be reproduced here (possibly Vercel-IP blocking or a transient
// outage). GetDayTrends, the replacement candidate, returns HTTP 520 on
// every attempt, so it cannot replace trends24.in right now.
// ---------------------------------------------------------------------------
const TRENDS24_PATH: Record<Country, string> = {
  US: "united-states",
  GB: "united-kingdom",
  AU: "australia",
};

async function fetchXTrends(geo: Country): Promise<FetchResult> {
  const html = await fetchText(`https://trends24.in/${TRENDS24_PATH[geo]}/`);
  const out: TrendItem[] = [];
  const seen = new Set<string>();
  const re =
    /<a[^>]*href="(https:\/\/twitter\.com\/search\?q=[^"]+)"[^>]*class=trend-link[^>]*>([^<]+)<\/a>|<a[^>]*class=trend-link[^>]*href="(https:\/\/twitter\.com\/search\?q=[^"]+)"[^>]*>([^<]+)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null && out.length < 20) {
    const url = m[1] ?? m[3];
    const name = decodeEntities((m[2] ?? m[4] ?? "").trim());
    if (!url || !name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({
      id: `x-trends-${geo}-${out.length}`,
      title: name,
      url,
      source: "x-trends",
      country: geo,
      publishedAt: null,
    });
  }
  return { items: out };
}

// ---------------------------------------------------------------------------
// Source 5 — Hacker News top stories (official Firebase API, free, no key).
// Tech-heavy, but a genuine trending list; Be can filter it out by source.
// ---------------------------------------------------------------------------
interface HnItem {
  id: number;
  title?: string;
  url?: string;
  score?: number;
  descendants?: number;
  time?: number;
  type?: string;
}

async function fetchHackerNews(): Promise<FetchResult> {
  const ids = await fetchJson<number[]>("https://hacker-news.firebaseio.com/v0/topstories.json");
  const top = (Array.isArray(ids) ? ids : []).slice(0, 12);
  const settled = await Promise.allSettled(
    top.map((id) => fetchJson<HnItem>(`https://hacker-news.firebaseio.com/v0/item/${id}.json`)),
  );
  const out: TrendItem[] = [];
  for (const r of settled) {
    if (r.status !== "fulfilled") continue;
    const it = r.value;
    if (!it.title) continue;
    const title = it.title;
    out.push({
      id: `hacker-news-US-${out.length}`,
      title,
      url: it.url ?? `https://news.ycombinator.com/item?id=${it.id}`,
      source: "hacker-news",
      country: "US",
      publishedAt: it.time ? new Date(it.time * 1000).toISOString() : null,
      trafficLabel:
        typeof it.score === "number"
          ? `${formatCompact(it.score)} points${
              typeof it.descendants === "number"
                ? ` · ${formatCompact(it.descendants)} comments`
                : ""
            }`
          : undefined,
    });
  }
  return { items: out };
}

// ---------------------------------------------------------------------------
// Source 6 — Bluesky trending topics (official public API, free, no key).
// GET public.api.bsky.app/xrpc/app.bsky.unspecced.getTrendingTopics —
// returns currently-trending topics, each with a one-line description.
// Global only, no per-item timestamp: the list itself is "trending now", so
// its items are shown without a time label (see LIVE_LIST_SOURCES).
// ---------------------------------------------------------------------------
interface BlueskyTopicsResponse {
  topics?: { topic: string; displayName?: string; link: string; description?: string }[];
}

async function fetchBluesky(): Promise<FetchResult> {
  const data = await fetchJson<BlueskyTopicsResponse>(
    "https://public.api.bsky.app/xrpc/app.bsky.unspecced.getTrendingTopics?limit=10",
  );
  const items: TrendItem[] = (data.topics ?? [])
    .filter((t) => t.topic && t.link)
    .slice(0, 10)
    .map((t, i) => ({
      id: `bluesky-US-${i}`,
      title: t.displayName || t.topic,
      url: t.link.startsWith("http") ? t.link : `https://bsky.app${t.link}`,
      source: "bluesky" as const,
      country: "US" as const,
      publishedAt: null,
      description: t.description || undefined,
    }));
  return { items };
}

// ---------------------------------------------------------------------------
// Source 7 — Mastodon trending links (official public API, free, no key).
// GET mastodon.social/api/v1/trends/links — links shared widely on the
// fediverse right now, each with title, description, image and a real
// published_at. Global only, English only (language filter).
// ---------------------------------------------------------------------------
interface MastodonLink {
  url: string;
  title?: string;
  description?: string;
  image?: string;
  published_at?: string;
  language?: string;
}

async function fetchMastodon(): Promise<FetchResult> {
  const links = await fetchJson<MastodonLink[]>(
    "https://mastodon.social/api/v1/trends/links?limit=10",
  );
  const items: TrendItem[] = (Array.isArray(links) ? links : [])
    .filter((l) => l.url && l.title && (l.language === "en" || !l.language))
    .slice(0, 10)
    .map((l, i) => ({
      id: `mastodon-US-${i}`,
      title: decodeEntities(l.title!),
      url: l.url,
      source: "mastodon" as const,
      country: "US" as const,
      publishedAt: l.published_at ? new Date(l.published_at).toISOString() : null,
      description: l.description ? decodeEntities(l.description) : undefined,
      thumbnail: l.image || undefined,
    }));
  return { items };
}

// ---------------------------------------------------------------------------
// Aggregation + 30-minute in-memory cache.
// ---------------------------------------------------------------------------
type FetchPlan = { source: SourceKey; country: Country; run: () => Promise<FetchResult> };

function buildPlan(countryFilter?: Country, sourceFilter?: SourceKey): FetchPlan[] {
  const countries = countryFilter ? [countryFilter] : COUNTRIES;
  const sources = sourceFilter ? [sourceFilter] : ALL_SOURCES;
  const plan: FetchPlan[] = [];
  for (const source of sources) {
    if (source === "hacker-news" || source === "bluesky" || source === "mastodon" || source === "trendreport") {
      // Global lists, fetched once, tagged US.
      if (!countryFilter || countryFilter === "US") {
        plan.push({
          source,
          country: "US",
          run:
            source === "hacker-news"
              ? fetchHackerNews
              : source === "bluesky"
                ? fetchBluesky
                : source === "mastodon"
                  ? fetchMastodon
                  : fetchTrendReport,
        });
      }
      continue;
    }
    for (const geo of countries) {
      if (source === "youtube") plan.push({ source, country: geo, run: () => fetchYouTubeTrending(geo) });
      else if (source === "google-trends") plan.push({ source, country: geo, run: () => fetchGoogleTrends(geo) });
      else if (source === "x-trends") plan.push({ source, country: geo, run: () => fetchXTrends(geo) });
      else if (source === "google-news") plan.push({ source, country: geo, run: () => fetchGoogleNews(geo) });
    }
  }
  return plan;
}

interface CacheEntry {
  at: number;
  data: TrendsResult;
}

const cache = new Map<string, CacheEntry>();

export async function getTrends(opts?: {
  country?: Country;
  source?: SourceKey;
  sort?: SortMode;
}): Promise<TrendsResult> {
  const sort = opts?.sort ?? "default";
  const key = `${opts?.country ?? "ALL"}:${opts?.source ?? "ALL"}:${sort}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;

  const now = Date.now();
  const plan = buildPlan(opts?.country, opts?.source);
  const status: Record<SourceKey, SourceStatus> = {
    youtube: { ok: false, count: 0, ms: 0 },
    trendreport: { ok: false, count: 0, ms: 0 },
    "google-trends": { ok: false, count: 0, ms: 0 },
    "x-trends": { ok: false, count: 0, ms: 0 },
    "google-news": { ok: false, count: 0, ms: 0 },
    "hacker-news": { ok: false, count: 0, ms: 0 },
    bluesky: { ok: false, count: 0, ms: 0 },
    mastodon: { ok: false, count: 0, ms: 0 },
  };

  const settled = await Promise.allSettled(
    plan.map(async (p) => {
      const t0 = Date.now();
      try {
        const res = await p.run();
        return { source: p.source, items: res.items, dropped24h: res.dropped24h ?? 0, ms: Date.now() - t0 };
      } catch (e) {
        return { source: p.source, items: [] as TrendItem[], dropped24h: 0, ms: Date.now() - t0, error: String(e) };
      }
    }),
  );

  const collected: TrendItem[] = [];
  for (const r of settled) {
    if (r.status !== "fulfilled") continue;
    const s = status[r.value.source];
    // 24h filter. EXCEPTION — YouTube: the trending chart is itself a live
    // list, so a video on it IS viral right now; the filter cannot use the
    // trending endpoint's `published` anyway (it is the list snapshot time,
    // "0 seconds ago" for every item — verified). Real publish dates come
    // from the per-video endpoint and are shown on the item, but they do
    // not drop videos from the chart.
    const skip24h = r.value.source === "youtube";
    const kept = skip24h
      ? r.value.items
      : r.value.items.filter((it) => within24h(it, r.value.source, now));
    const droppedHere = skip24h ? 0 : r.value.items.length - kept.length;
    s.count += kept.length;
    s.dropped24h = (s.dropped24h ?? 0) + r.value.dropped24h + droppedHere;
    s.ms = Math.max(s.ms, r.value.ms);
    if ("error" in r.value && r.value.error) {
      s.ok = false;
      s.error = r.value.error;
    } else {
      s.ok = true;
    }
    collected.push(...kept);
  }
  // Sources that were not in the plan (filtered out) stay ok=false/count=0;
  // mark them as skipped, not failed.
  for (const src of ALL_SOURCES) {
    const inPlan = plan.some((p) => p.source === src);
    if (!inPlan) {
      status[src] = { ok: true, count: 0, ms: 0, error: "skipped by filter" };
    }
  }

  // Dedupe by (country + normalised title), keeping the first occurrence in
  // source-priority order. Then order: country US, GB, AU; within a country,
  // source priority; within a source, native rank.
  const seenTitles = new Set<string>();
  const deduped = collected.filter((it) => {
    const k = `${it.country}|${normTitle(it.title)}`;
    if (seenTitles.has(k)) return false;
    seenTitles.add(k);
    return true;
  });

  const countryRank: Record<Country, number> = { US: 0, GB: 1, AU: 2 };
  deduped.sort((a, b) => {
    const dc = countryRank[a.country] - countryRank[b.country];
    if (dc !== 0) return dc;
    const ds =
      SOURCE_PRIORITY.indexOf(a.source) - SOURCE_PRIORITY.indexOf(b.source);
    if (ds !== 0) return ds;
    return 0; // stable sort keeps native rank within a source
  });

  const sorted = sortTrendItems(deduped, sort);

  const result: TrendsResult = {
    updatedAt: new Date().toISOString(),
    countries: opts?.country ? [opts.country] : [...COUNTRIES],
    items: sorted,
    sources: status,
    topics: buildYouTubeTopics(sorted),
    risingPhrases: buildRisingPhrases(sorted),
  };
  cache.set(key, { at: Date.now(), data: result });
  return result;
}
