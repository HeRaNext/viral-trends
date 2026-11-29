import { connection } from "next/server";
import Dashboard from "@/components/Dashboard";
import { getTrends } from "@/lib/trends";

// Live data page: render at request time (blocking), never prerender.
export const instant = false;

export default async function Home() {
  // This page is live data: render at request time, never prerender.
  await connection();
  const initial = await getTrends();
  return (
    <main className="mx-auto max-w-3xl px-4 py-6 sm:py-10">
      <header>
        <h1 className="text-2xl font-bold text-zinc-900 sm:text-3xl">
          Viral Trends — US · UK · AU
        </h1>
        <p className="mt-1 text-sm text-zinc-600">
          Only what went viral in the last 24 hours in the USA, UK and
          Australia — YouTube trending videos with real view counts, grouped
          into topics; Google searches, X topics, top news, Bluesky trends
          and Mastodon links. Pick a topic, open the link, check it yourself.
        </p>
        <p className="mt-1 text-xs text-zinc-400">
          YouTube view counts come from Invidious video pages; trending lists
          update every few minutes at most — this page refreshes automatically
          every 60 seconds.
        </p>
      </header>

      <div className="mt-6">
        <Dashboard initial={initial} />
      </div>

      <footer className="mt-10 border-t border-zinc-200 pt-4 text-xs text-zinc-400">
        Sources: YouTube trending (via Invidious), TrendReport stories,
        Google Trends, X via trends24.in, Google News, Hacker News, Bluesky,
        Mastodon. No API keys, no logins, no paid services. Full data as JSON:{" "}
        <a href="/api/trends" target="_blank" rel="noopener noreferrer" className="underline">
          /api/trends
        </a>
      </footer>
    </main>
  );
}
