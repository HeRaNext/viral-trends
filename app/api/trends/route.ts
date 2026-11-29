import { NextRequest, NextResponse } from "next/server";
import { ALL_SOURCES, COUNTRIES, getTrends, type Country, type SortMode, type SourceKey } from "@/lib/trends";

// GET /api/trends — the JSON feed. Full data as an array.
//   ?country=US | GB | AU   (default: all three)
//   ?source=youtube | trendreport | google-trends | x-trends | google-news | hacker-news | bluesky | mastodon
//   ?sort=views | recent   (default: source-priority order)
// Only the last 24 hours are returned; the response also carries YouTube
// topics + rising phrases built from the day's trending titles.
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const countryRaw = params.get("country")?.toUpperCase();
  const sourceRaw = params.get("source")?.toLowerCase();
  const sortRaw = params.get("sort")?.toLowerCase();

  if (countryRaw && !(COUNTRIES as string[]).includes(countryRaw)) {
    return NextResponse.json(
      { error: `country must be one of: ${COUNTRIES.join(", ")}` },
      { status: 400 },
    );
  }
  if (sourceRaw && !(ALL_SOURCES as string[]).includes(sourceRaw)) {
    return NextResponse.json(
      { error: `source must be one of: ${ALL_SOURCES.join(", ")}` },
      { status: 400 },
    );
  }
  if (sortRaw && !["views", "recent"].includes(sortRaw)) {
    return NextResponse.json(
      { error: "sort must be one of: views, recent" },
      { status: 400 },
    );
  }

  const data = await getTrends({
    country: countryRaw as Country | undefined,
    source: sourceRaw as SourceKey | undefined,
    sort: sortRaw as SortMode | undefined,
  });
  return NextResponse.json(data);
}
