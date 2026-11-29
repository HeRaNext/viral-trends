// Viral Trends — server-side trending-data aggregation.
// No API keys, no logins, no paid services. Every source below is a free
// public feed/API/page. Each fetcher never throws: on any failure it returns
// [] and the failure is recorded in the per-source status, so one dead source
// can never take the page down.

import { XMLParser } from "fast-xml-parser";

export type Country = "US" | "GB" | "AU";
export type SourceKey =
  | "youtube"
  | "google-trends"
  | "x-trends"
  | "google-news"
  | "wikipedia"
  | "hacker-news";

export interface TrendItem {
  id: string;
  title: string;
  url: string;
  source: SourceKey;
  country: Country;
  publishedAt: string | null;
  trafficLabel?: string;
  thumbnail?: string;
}

export interface SourceStatus {
  ok: boolean;
  count: number;
  ms: number;
  error?: string;
}

export interface TrendsResult {
  updatedAt: string;
  countries: Country[];
  items: TrendItem[];
  sources: Record<SourceKey, SourceStatus>;
}

export const COUNTRIES: Country[] = ["US", "GB", "AU"];

export const COUNTRY_LABEL: Record<Country, string> = {
  US: "USA",
  GB: "UK",
  AU: "Australia",
};

export const SOURCE_META: Record<SourceKey, { label: string; blurb: string }> = {
  youtube: { label: "YouTube", blurb: "Trending videos on YouTube" },
  "google-trends": { label: "Google Trends", blurb: "Trending Google searches" },
  "x-trends": { label: "X / Twitter", blurb: "Trending topics on X" },
  "google-news": { label: "Google News", blurb: "Top stories right now" },
  wikipedia: { label: "Wikipedia", blurb: "Most-read Wikipedia articles" },
  "hacker-news": { label: "Hacker News", blurb: "Top stories on Hacker News" },
};

export const ALL_SOURCES: SourceKey[] = [
  "youtube",
  "google-trends",
  "x-trends",
  "google-news",
  "wikipedia",
  "hacker-news",
];

// Order items are presented in: YouTube first (closest to Be's video-topic
// need), then search trends, then X, news, Wikipedia, Hacker News.
const SOURCE_PRIORITY: SourceKey[] = [
  "youtube",
  "google-trends",
  "x-trends",
  "google-news",
  "wikipedia",
  "hacker-news",
];

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const FETCH_TIMEOUT_MS = 12_000;

async function fetchText(url: string, headers?: Record<string, string>): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "*/*", ...(headers ?? {}) },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    // Never cache upstream responses in Next's fetch cache — we run our own
    // 5-minute cache in getTrends().
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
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
// Source 1 — Google Trends "Trending now" RSS (public feed, no key).
// NOTE: the old daily URL (.../trendingsearches/daily/rss) is RETIRED and
// returns 404 (confirmed Nov 2026). The live one is /trending/rss?geo=XX.
// ---------------------------------------------------------------------------
const xmlParser = new XMLParser();

interface RssItem {
  title?: string;
  link?: string;
  pubDate?: string;
  [key: string]: unknown;
}

function parseRss(xml: string): RssItem[] {
  const doc = xmlParser.parse(xml) as { rss?: { channel?: { item?: RssItem | RssItem[] } } };
  const raw = doc?.rss?.channel?.item;
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

async function fetchGoogleTrends(geo: Country): Promise<TrendItem[]> {
  const xml = await fetchText(`https://trends.google.com/trending/rss?geo=${geo}`);
  const items = parseRss(xml).slice(0, 20);
  return items
    .filter((it) => it.title && it.link)
    .map((it, i) => {
      const traffic = typeof it["ht:approx_traffic"] === "string" ? it["ht:approx_traffic"] : "";
      return {
        id: `google-trends-${geo}-${i}`,
        title: decodeEntities(String(it.title)),
        url: String(it.link),
        source: "google-trends" as const,
        country: geo,
        publishedAt: it.pubDate ? new Date(String(it.pubDate)).toISOString() : null,
        trafficLabel: traffic ? `${traffic} searches` : undefined,
      };
    });
}

// ---------------------------------------------------------------------------
// Source 2 — YouTube trending, via the public Invidious API.
// Invidious is an open-source YouTube front-end; its /api/v1/trending
// endpoint takes a region and needs no key. We use the one healthy public
// instance that exposes the API (api.invidious.io/instances.json lists only
// one api:true instance as of Nov 2026). If it goes down, this source
// degrades to empty — the page keeps working on the others.
// ---------------------------------------------------------------------------
const INVIDIOUS_BASE = "https://yt.chocolatemoo53.com";

interface InvidiousVideo {
  title?: string;
  videoId?: string;
  viewCount?: number;
  published?: number;
  videoThumbnails?: { url: string; width: number; quality: string }[];
}

async function fetchYouTubeTrending(region: Country): Promise<TrendItem[]> {
  const videos = await fetchJson<InvidiousVideo[]>(
    `${INVIDIOUS_BASE}/api/v1/trending?region=${region}`,
  );
  return (Array.isArray(videos) ? videos : [])
    .filter((v) => v.title && v.videoId)
    .slice(0, 20)
    .map((v, i) => {
      const thumb = v.videoThumbnails?.find((t) => t.width >= 300 && t.width <= 400)
        ?? v.videoThumbnails?.[0];
      return {
        id: `youtube-${region}-${i}`,
        title: String(v.title),
        url: `https://www.youtube.com/watch?v=${v.videoId}`,
        source: "youtube" as const,
        country: region,
        publishedAt: v.published ? new Date(v.published * 1000).toISOString() : null,
        trafficLabel:
          typeof v.viewCount === "number" && v.viewCount > 0
            ? `${formatCompact(v.viewCount)} views`
            : undefined,
        thumbnail: thumb?.url,
      };
    });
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

async function fetchGoogleNews(geo: Country): Promise<TrendItem[]> {
  const xml = await fetchText(`https://news.google.com/rss?${NEWS_PARAMS[geo]}`);
  const items = parseRss(xml).slice(0, 15);
  return items
    .filter((it) => it.title && it.link)
    .map((it, i) => ({
      id: `google-news-${geo}-${i}`,
      title: decodeEntities(String(it.title)),
      url: String(it.link),
      source: "google-news" as const,
      country: geo,
      publishedAt: it.pubDate ? new Date(String(it.pubDate)).toISOString() : null,
    }));
}

// ---------------------------------------------------------------------------
// Source 4 — X / Twitter trends, via trends24.in (public page, scraped with
// Be's explicit permission). The page lists trends as plain HTML links with
// class "trend-link". No login, no key. Links go to X search for the topic.
// ---------------------------------------------------------------------------
const TRENDS24_PATH: Record<Country, string> = {
  US: "united-states",
  GB: "united-kingdom",
  AU: "australia",
};

async function fetchXTrends(geo: Country): Promise<TrendItem[]> {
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
  return out;
}

// ---------------------------------------------------------------------------
// Source 5 — Wikipedia most-read articles (Wikimedia Pageviews API, free,
// no key, Cloudflare-cached). Data lags ~48h, so we ask for 2 days ago.
// This is a global English list, shown under US (the largest English
// readership). Filtered to real articles only.
// ---------------------------------------------------------------------------
function wikiDate(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 86400_000);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  return `${y}/${mo}/${da}`;
}

interface WikiTopResponse {
  items?: { articles?: { article: string; views: number; rank: number }[] }[];
}

const WIKI_SKIP = /^(Main_Page|Special:|Wikipedia:|File:|Category:|Template:|Help:|Portal:|MediaWiki:|Talk:|User:)/;

interface WikiImageResponse {
  query?: {
    pages?: { title?: string; thumbnail?: { source?: string } }[];
  };
}

// Free Wikimedia Pageimages API: one batched call for up to 15 article
// thumbnails (no key). Returns {} on any failure — callers just show no
// thumbnail for those articles.
// NOTE: en.wikipedia.org rate-limits the generic browser User-Agent this
// app uses elsewhere (HTTP 429), so this call uses a descriptive UA per
// Wikimedia's API etiquette instead.
async function fetchWikipediaThumbs(titles: string[]): Promise<Record<string, string>> {
  if (titles.length === 0) return {};
  try {
    const res = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&prop=pageimages&piprop=thumbnail&pithumbsize=320&format=json&formatversion=2&titles=${encodeURIComponent(titles.join("|"))}`,
      {
        headers: { "User-Agent": "ViralTrends/1.0 (https://vt24s.vercel.app/)" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        cache: "no-store",
      },
    );
    if (!res.ok) return {};
    const data = (await res.json()) as WikiImageResponse;
    const out: Record<string, string> = {};
    for (const p of data.query?.pages ?? []) {
      if (p.title && p.thumbnail?.source) {
        out[p.title.replace(/ /g, "_")] = p.thumbnail.source;
      }
    }
    return out;
  } catch {
    return {};
  }
}

async function fetchWikipedia(): Promise<TrendItem[]> {
  const date = wikiDate(2);
  const data = await fetchJson<WikiTopResponse>(
    `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access/${date}`,
  );
  const articles = (data.items?.[0]?.articles ?? []).filter((a) => !WIKI_SKIP.test(a.article));
  const top = articles.slice(0, 15);
  const thumbs = await fetchWikipediaThumbs(top.map((a) => a.article));
  return top.map((a, i) => ({
    id: `wikipedia-US-${i}`,
    title: a.article.replace(/_/g, " "),
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(a.article)}`,
    source: "wikipedia" as const,
    country: "US" as const,
    publishedAt: new Date(`${date.replace(/\//g, "-")}T12:00:00Z`).toISOString(),
    trafficLabel: `${formatCompact(a.views)} reads`,
    thumbnail: thumbs[a.article],
  }));
}

// ---------------------------------------------------------------------------
// Source 6 — Hacker News top stories (official Firebase API, free, no key).
// Tech-heavy, but a genuine trending list; Be can filter it out by source.
// ---------------------------------------------------------------------------
interface HnItem {
  id: number;
  title?: string;
  url?: string;
  score?: number;
  time?: number;
  type?: string;
}

async function fetchHackerNews(): Promise<TrendItem[]> {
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
      trafficLabel: typeof it.score === "number" ? `${formatCompact(it.score)} points` : undefined,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Aggregation + 5-minute in-memory cache.
// ---------------------------------------------------------------------------
type FetchPlan = { source: SourceKey; country: Country; run: () => Promise<TrendItem[]> };

function buildPlan(countryFilter?: Country, sourceFilter?: SourceKey): FetchPlan[] {
  const countries = countryFilter ? [countryFilter] : COUNTRIES;
  const sources = sourceFilter ? [sourceFilter] : ALL_SOURCES;
  const plan: FetchPlan[] = [];
  for (const source of sources) {
    if (source === "wikipedia" || source === "hacker-news") {
      // Global (English) lists, fetched once, tagged US.
      if (!countryFilter || countryFilter === "US") {
        plan.push({
          source,
          country: "US",
          run: source === "wikipedia" ? fetchWikipedia : fetchHackerNews,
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
}): Promise<TrendsResult> {
  const key = `${opts?.country ?? "ALL"}:${opts?.source ?? "ALL"}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;

  const plan = buildPlan(opts?.country, opts?.source);
  const status: Record<SourceKey, SourceStatus> = {
    youtube: { ok: false, count: 0, ms: 0 },
    "google-trends": { ok: false, count: 0, ms: 0 },
    "x-trends": { ok: false, count: 0, ms: 0 },
    "google-news": { ok: false, count: 0, ms: 0 },
    wikipedia: { ok: false, count: 0, ms: 0 },
    "hacker-news": { ok: false, count: 0, ms: 0 },
  };

  const settled = await Promise.allSettled(
    plan.map(async (p) => {
      const t0 = Date.now();
      try {
        const items = await p.run();
        return { source: p.source, items, ms: Date.now() - t0 };
      } catch (e) {
        return { source: p.source, items: [] as TrendItem[], ms: Date.now() - t0, error: String(e) };
      }
    }),
  );

  const collected: TrendItem[] = [];
  for (const r of settled) {
    if (r.status !== "fulfilled") continue;
    const s = status[r.value.source];
    s.count += r.value.items.length;
    s.ms = Math.max(s.ms, r.value.ms);
    if ("error" in r.value && r.value.error) {
      s.ok = false;
      s.error = r.value.error;
    } else {
      s.ok = true;
    }
    collected.push(...r.value.items);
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

  const result: TrendsResult = {
    updatedAt: new Date().toISOString(),
    countries: opts?.country ? [opts.country] : [...COUNTRIES],
    items: deduped,
    sources: status,
  };
  cache.set(key, { at: Date.now(), data: result });
  return result;
}
