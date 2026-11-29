# Viral Trends — US · UK · AU

A simple one-page website that shows what is going viral / trending **right
now** in the USA, UK and Australia — so you can pick documentary video
topics. Title + link only; you open the link and check the views yourself.

- **Live page:** `/` — country tabs (All / USA / UK / Australia), source
  filter as a one-line chip list ("Clear All" active by default, click a
  source chip to show only that source), auto-refresh every 60 seconds
  with a countdown. Items show a thumbnail on mobile and desktop
  (YouTube video thumbnails and Wikipedia article images, both free, no
  key); items whose source carries no image show a small neutral
  placeholder tile with the source name instead, so rows stay aligned.
- **JSON feed:** `/api/trends` returns
  `{ updatedAt, countries: ["US","GB","AU"], items: [...] }` — the full data
  as an array. Filters: `?country=US` and `?source=youtube`.
- **No API keys. No logins. No paid services. No database.**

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
`lib/trends.ts`), cached in memory for 5 minutes, and served to the page.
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
  "thumbnail": "https://…"
}
```

`trafficLabel` is included only when the source gives it for free (e.g.
YouTube view counts from Invidious, Google Trends traffic bands, Wikipedia
reads). No view counts are fetched through any key.

## Sources in use (verified live 2026-11-30)

| Source | What it is | How we fetch it | Freshness |
|---|---|---|---|
| YouTube trending | Trending videos per region (US/GB/AU) | Invidious public API `GET /api/v1/trending?region=XX` (open-source YouTube front-end, no key). Instance: `yt.chocolatemoo53.com` | Minutes |
| Google Trends | "Trending now" searches per country | Public RSS `https://trends.google.com/trending/rss?geo=XX` (no key). Traffic band comes free in the feed | Minutes–hourly |
| X / Twitter trends | Top X topics per country | Public page `trends24.in/<country>/` — plain HTML list of trend links, parsed server-side (public page, no login) | Minutes |
| Google News | Top stories per country | Public RSS `https://news.google.com/rss?hl=…&gl=…&ceid=…` (no key). Top stories = highest-traffic news | Minutes |
| Wikipedia most-read | Most-read English Wikipedia articles | Wikimedia Pageviews API `…/metrics/pageviews/top/en.wikipedia/all-access/<date>` (free, no key). Data lags ~48h, so we use 2 days ago. Global English list, shown under US. Article images come from the free Wikimedia Pageimages API (`action=query&prop=pageimages`, one batched call, no key); articles without an image get no thumbnail | Daily |
| Hacker News | Top stories | Official Firebase API `hacker-news.firebaseio.com/v0/topstories.json` + item fetches (free, no key) | Minutes |

## Sources evaluated and REJECTED (with reasons)

| Source | Verdict | Why |
|---|---|---|
| YouTube Data API v3 | Rejected — by Be's order | Needs an API key; Be said no keys at all. The official trending list is replaced here by Invidious. |
| Reddit (public JSON) | Rejected — shut down | Reddit announced 2026-05-28 it was shutting down unauthenticated `.json`; anonymous requests now return 403, including from datacenter IPs. RSS is degraded (~1 req/min + 429/403). Verified from this machine: JSON returns the HTML block page, RSS returns empty. |
| TikTok | Rejected — no free access | No public trending API; Creative Center data needs login/JS. No keyless feed exists. |
| Facebook / Instagram | Rejected — no free access | No trending API at all; all content is login-walled. |
| X / Twitter (official) | Rejected — no free access | Official API is paid and needs a key. Trends come instead from the public trends24.in page. |
| yt-dlp (YouTube trending) | Rejected — blocked + not deployable | From a datacenter IP YouTube redirects `/feed/trending` to the home page and yt-dlp returns 0 results (verified). It also cannot run on Vercel serverless (no binary). |
| YouTube page scrape | Rejected — unreliable | `/feed/trending` HTML redirects to the home page from this IP; no `videoId` data in the returned page (verified). Invidious is the reliable route instead. |
| Piped API | Rejected — no working host | `piped.video/api/v1/trending` returns the SPA HTML shell; `api.piped.video` returns empty. No usable API host found. |
| Dailymotion trending API | Rejected — junk content | The API works (`api.dailymotion.com/videos?sort=trending`), but the trending list is dominated by low-quality drama spam — useless for documentary topics. |
| Old Google Trends endpoints | Rejected — retired | `…/trendingsearches/daily/rss`, `…/api/dailytrends`, `…/api/realtimetrends` all return 404 — Google retired them in 2024. The live feed is `/trending/rss` (in use above). |
| GitHub Trending / Product Hunt | Rejected — wrong audience | Real trending lists, but tech-only — not useful for documentary topics. |
| News APIs (NewsAPI, Mediastack…) | Rejected — need keys | All need a (paid) API key. Google News RSS covers the news angle for free. |
| TikTok/Facebook/Instagram scrapers, paid trend tools (BuzzSumo, Exploding Topics, Ahrefs…) | Rejected — paid or login-walled | Either paid, or the underlying data is login-walled at the source. |

## Honest limits

- **Per-second refresh is not real.** Trending lists themselves update every
  few minutes at best. The page polls every 60 seconds and the server caches
  for 5 minutes — that is the real cadence.
- **YouTube depends on one community Invidious instance**
  (`yt.chocolatemoo53.com` — the only public instance exposing the API as of
  Nov 2026). If that instance goes down, the YouTube section goes empty until
  it comes back or the instance is swapped in `lib/trends.ts`
  (`INVIDIOUS_BASE`). The other sources keep working.
- **Reddit, TikTok, Facebook, Instagram cannot be added for free** — their
  trending data is login-walled or paid at the source (see the table above).
- **Only YouTube and Wikipedia items have real thumbnails.** Google
  Trends, X, Google News and Hacker News feeds carry no image at all, so
  those rows show a plain placeholder tile with the source name. No image
  is ever invented or fetched from article pages.
- **Wikipedia data is ~2 days old** (the API lags ~48 hours). It shows what
  people were reading, not what broke in the last hour.
- **"Viral" here means "top of a trending list"** — each source ranks its own
  way (views, searches, upvotes, reads). There is no single cross-platform
  view count, and none is invented.
- **Scraping note:** the only scraped source is trends24.in, a public page
  with no login. Requests are gentle (once per 5-minute cache window per
  country) and respect the site's public HTML. If it changes its markup, the
  X section goes empty and the rest keeps working.
