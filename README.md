# Viral Trends — US · UK · AU

A simple one-page website that shows what went viral in the **last 24
hours** in the USA, UK and Australia — so you can pick documentary video
topics. No API keys. No logins. No paid services. No database.

- **Live page:** `/` — country tabs (All / USA / UK / Australia), sort
  control ("সবচেয়ে বেশি ভিউ" most viewed / "সবচেয়ে নতুন" most recent),
  source filter as a one-line chip list ("Clear All" active by default,
  click a source chip to show only that source), auto-refresh every 60
  seconds with a countdown.
- **Topics today:** the day's YouTube trending videos are grouped into
  topics from their titles — each topic shows how many videos and how
  many distinct channels cover it, total views, and the top video. Tap a
  topic to see only its videos. Below it, the phrases rising in today's
  trending video titles (how many videos carry each phrase).
- **TrendReport stories:** the stories YouTube creators are covering,
  from TrendReport's public RSS feed — each story shows how many channels
  cover it, total views, and its niche (Film and TV, Sports, Gaming…).
- **View counts:** YouTube items show the real view count and channel
  name (from Invidious video pages — the trending endpoint returns 0 for
  most videos, so each video is looked up once). View counts exist only
  for YouTube and TrendReport stories; no numbers are invented for other sources.
- **JSON feed:** `/api/trends` returns
  `{ updatedAt, countries: ["US","GB","AU"], items: [...], topics: [...],
  risingPhrases: [...] }` — the full data as an array. Filters:
  `?country=US`, `?source=youtube`, `?sort=views|recent`.
- **24-hour rule:** only items published (or trending) within the last 24
  hours are shown. Anything with a known publish time older than 24h is
  dropped — the per-source counts show how many were hidden. X and
  Bluesky carry no per-item timestamp, but their lists are live "trending
  now / today" lists, so their items are shown without a time label. The
  same applies to YouTube: the trending chart itself is live, so a video
  on it is viral right now — its real publish date (from the per-video
  lookup) is shown, but it does not drop the video from the chart.

## Run it

```bash
npm install
npm run dev     # http://localhost:3000
```

Production build:

```bash
npm run build
npm run start
```

## Deploy to Vercel

1. Push this folder to a GitHub repo (or drag the folder into
   [vercel.com/new](https://vercel.com/new)).
2. Framework preset: **Next.js**. No environment variables needed.
3. Deploy. That is all — there is nothing to configure.

## How it works

All data is fetched **server-side** in `app/api/trends/route.ts` (via
`lib/trends.ts`), cached in memory for 30 minutes, and served to the page.
The browser never calls the sources directly. If a source fails, it is
skipped and the page shows the others plus a small note — the page never
crashes because of one dead source.

Item shape:

```json
{
  "id": "youtube-US-0",
  "title": "…",
  "url": "https://www.youtube.com/watch?v=…",
  "source": "youtube",
  "country": "US",
  "publishedAt": "2026-11-30T…Z",
  "trafficLabel": "1.2M views",
  "thumbnail": "https://…",
  "viewCount": 1200000,
  "channel": "…",
  "description": "…",
  "publisher": "…"
}
```

`viewCount` / `channel` are YouTube only. `channelCount` / `category`
are TrendReport stories only (channels covering the story, niche).
`description` is included only
when the source gives a one-line context (Bluesky topic description,
Mastodon link description, Google Trends' top related headline).
`publisher` is Google News only. `trafficLabel` is included only when the
source gives it for free (e.g. YouTube view counts, Google Trends traffic
bands, Hacker News points + comments). No view counts are fetched through
any key.

Sort rule: "most viewed" puts items with a real view count first (highest
first); items without a count keep their order after them. "Most recent"
puts the newest publish time first; items without a time keep their order
after the dated ones. Only YouTube items have view counts, so "most viewed"
is effectively the YouTube trending chart ranked by views, followed by the
other sources in their usual order. TrendReport story totals (views across
all channels covering the story) are much larger than single-video views,
so in "most viewed" mode stories rank at the top — the label always says
how many channels the total comes from, so the two kinds of counts are
never confused.

Topics are built from the day's YouTube trending titles only: titles are
reduced to significant words, 2–3 word phrases are counted across videos,
and each video joins its best-matching phrase. No history is kept, so no
"× vs average" growth multiple is shown — a phrase's count is simply how
many of today's trending videos carry it. This is the trendreport.com
*format* (topics with channel counts + total views, rising title phrases,
most-viewed trending videos) rebuilt from our free sources only; its pages
are bot-checked (HTTP 403 from this VM) and are not scraped.

## Sources in use (verified live 2026-11-30)

| Source | What it is | How we fetch it | Freshness |
|---|---|---|---|
| YouTube trending | Trending videos per region (US/GB/AU) | Invidious public API `GET /api/v1/trending?region=XX` (open-source YouTube front-end, no key). Instance: `yt.chocolatemoo53.com`. View counts come from a second call per video, `GET /api/v1/videos/{id}` — the trending endpoint returns 0 for most videos (verified: 2 of 38 had a real count), the per-video endpoint returns the real one (verified: 35 of 38) | Minutes |
| TrendReport stories | Stories YouTube creators are covering, with channels + total views + niche | Public RSS `https://trendreport.com/trends/stories/feed/` (no key). Description text "N channels, X views. Niche" is parsed into channel count, total views and niche. One daily batch (09:00 UTC) — the 24h filter keeps only today's batch (verified: 25 of 50 items within 24h). **Bot-check warning:** the site answers 429 to generic browser UAs and 403 to curl from datacenter IPs, but 200 to a descriptive bot UA (`ViralTrends/1.0 …`), which is what this fetcher sends. If it blocks us again, the section goes empty and the rest keeps working | Daily batch |
| Google Trends | "Trending now" searches per country | Public RSS `https://trends.google.com/trending/rss?geo=XX` (no key). Traffic band comes free in the feed; the first related headline is shown as context | Minutes–hourly |
| X / Twitter trends | Top X topics per country | Public page `trends24.in/<country>/` — plain HTML list of trend links, parsed server-side (public page, no login). Verified live 2026-11-30: HTTP 200 on all three country pages and the production regex matches — the source is healthy; the earlier "X items not coming through" could not be reproduced from this VM (possibly Vercel-IP blocking or a transient outage) | Minutes |
| Google News | Top stories per country | Public RSS `https://news.google.com/rss?hl=…&gl=…&ceid=…` (no key). Top stories = highest-traffic news. Publisher name shown | Minutes |
| Hacker News | Top stories | Official Firebase API `hacker-news.firebaseio.com/v0/topstories.json` + item fetches (free, no key). Points + comment counts shown | Minutes |
| Bluesky | Trending topics (global) | Official public API `public.api.bsky.app/xrpc/app.bsky.unspecced.getTrendingTopics` (free, no key). Each topic has a one-line description. No per-item timestamp — the list itself is "trending now" | Minutes |
| Mastodon | Trending links (global) | Official public API `mastodon.social/api/v1/trends/links` (free, no key). Title + description + image + real publish time; English only | Minutes |

## Sources evaluated and REJECTED (with reasons)

| Source | Verdict | Why |
|---|---|---|
| Wikipedia most-read | Removed 2026-11-30 (owner's order) | Pageviews data lags ~2 days by design — it never brings updated information and fails the 24h rule by construction |
| YouTube Data API v3 | Rejected — by Be's order | Needs an API key; Be said no keys at all. The official trending list is replaced here by Invidious. TrendReport's 2M req/day quota is not available to us |
| Reddit (public JSON) | Rejected — shut down | Reddit announced 2026-05-28 it was shutting down unauthenticated `.json`; anonymous requests now return 403, including from datacenter IPs. RSS is degraded (~1 req/min + 429/403). Verified from this machine: JSON returns the HTML block page, RSS returns empty. |
| TikTok | Rejected — no free access | No public trending API; Creative Center data needs login/JS. No keyless feed exists. |
| Facebook / Instagram | Rejected — no free access | No trending API at all; all content is login-walled. |
| X / Twitter (official) | Rejected — no free access | Official API is paid and needs a key. Trends come instead from the public trends24.in page. |
| GetDayTrends | Rejected — down | X/Twitter trends by country with tweet counts, verified 200 in earlier research — but HTTP 520 on every attempt 2026-11-30 (4 tries, home + US page). Cannot be wired in while it answers 520 |
| WhatsTrending | Rejected — stale + heavy | Page loads (200, 590 KB) but it is an editorial blog, not a live trending list — the only date found was 10 days old. Fails the 24h rule |
| Free News API (freenewsapi.ai) | Rejected — needs a key | Marketed as "no key", but the live endpoints return HTTP 401 `api_key_required` (verified 2026-11-30) |
| Truth Social | Rejected — blocked | All API/page endpoints return Cloudflare 403 (verified 2026-11-30) |
| TrendReport HTML pages (trendreport.com/trends/, /topics/) | Not scraped — bot-checked | The pages return HTTP 403 with a bot check from this VM. Only the public stories RSS feed is used (see above); nothing is scraped from its HTML pages |
| yt-dlp (YouTube trending) | Rejected — blocked + not deployable | From a datacenter IP YouTube redirects `/feed/trending` to the home page and yt-dlp returns 0 results (verified). It also cannot run on Vercel serverless (no binary). |
| YouTube page scrape / youtubei browse | Rejected — unreliable | `/feed/trending` HTML returns 200 but contains 0 videoRenderer items from this IP (verified); the youtubei `browse` endpoint for FEtrending returns HTTP 400 (verified, two client versions). youtubei *search* works, but search needs a query, not a trending list. Invidious is the reliable route instead. |
| Piped API | Rejected — no working host | `piped.video/api/v1/trending` returns the SPA HTML shell; `api.piped.video` returns empty. No usable API host found. |
| Dailymotion trending API | Rejected — junk content | The API works (`api.dailymotion.com/videos?sort=trending`), but the trending list is dominated by low-quality drama spam — useless for documentary topics. |
| Old Google Trends endpoints | Rejected — retired | `…/trendingsearches/daily/rss`, `…/api/dailytrends`, `…/api/realtimetrends` all return 404 — Google retired them in 2024. The live feed is `/trending/rss` (in use above). |
| Swellmeter Trending API | Rejected — quota too tight + duplicate | Google trending searches, free 50 calls/day no key — but the app refreshes every 30 min (48 calls/day for one call), leaving no headroom, and it duplicates the Google Trends RSS we already fetch directly |
| Unique Domains trends API | Rejected — wrong audience | Real keyless trending-topics API, but curated startup/domain-name topics — not useful for documentary topics |
| GitHub Trending / Product Hunt / dev.to | Rejected — wrong audience | Real trending lists, but tech-only — not useful for documentary topics |
| News APIs (NewsAPI, Mediastack…) | Rejected — need keys | All need a (paid) API key. Google News RSS covers the news angle for free. |
| TikTok/Facebook/Instagram scrapers, paid trend tools (BuzzSumo, Exploding Topics, Ahrefs…) | Rejected — paid or login-walled | Either paid, or the underlying data is login-walled at the source. |
| Mastodon trending tags | Not wired — links are better | The tags endpoint works (verified), but tags are bare hashtag names with no description; the links endpoint gives title + description + publish time, so links are used instead |
| BBC News RSS | Not wired — duplicates Google News | The feed works (title + description + publish time, verified), but it is top-stories news, the same angle Google News already covers per country |

## Honest limits

- **Per-second refresh is not real.** Trending lists themselves update every
  few minutes at best. The page polls every 60 seconds and the server caches
  for 30 minutes — that is the real cadence.
- **Only the last 24 hours are shown.** A source whose data is older than a
  day drops out (Wikipedia was removed for exactly this reason). The
  24h filter runs on known publish times; X and Bluesky have no per-item
  time, so their live "trending now" lists are shown without a time label.
  YouTube is the same: the trending chart is live, so a video on it is
  viral right now — its real publish date is shown, but the chart does not
  drop videos by upload date.
- **YouTube depends on one community Invidious instance**
  (`yt.chocolatemoo53.com` — the only public instance exposing the API as of
  Nov 2026). If that instance goes down, the YouTube section goes empty until
  it comes back or the instance is swapped in `lib/trends.ts`
  (`INVIDIOUS_BASE`). The other sources keep working. The trending list is
  also short on some days (8 videos for US on 2026-11-30), and the 24h
  filter cuts it further — a thin YouTube day means thin topics, honestly
  shown.
- **View counts are YouTube only.** The per-video lookup costs one extra
  request per video per 30-minute cache window; if it fails for a video,
  that video simply shows no count — nothing is estimated.
- **Topics and rising phrases come from titles alone.** No history is kept,
  so there is no "× vs 4-week average" growth multiple — a phrase's number
  is how many of today's trending videos carry it. Grouping is by shared
  title phrases, not by an editor or by video content.
- **Reddit, TikTok, Facebook, Instagram cannot be added for free** — their
  trending data is login-walled or paid at the source (see the table above).
- **Only YouTube and Mastodon items have real thumbnails.** Google
  Trends, X, Google News, Bluesky and Hacker News feeds carry no image at
  all, so those rows show a plain placeholder tile with the source name. No
  image is ever invented or fetched from article pages.
- **"Viral" here means "top of a trending list"** — each source ranks its own
  way (views, searches, upvotes, reads). There is no single cross-platform
  view count, and none is invented.
- **Scraping note:** the only scraped source is trends24.in, a public page
  with no login. Requests are gentle (once per 30-minute cache window per
  country) and respect the site's public HTML. If it changes its markup, the
  X section goes empty and the rest keeps working.
