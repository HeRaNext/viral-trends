import { NextRequest, NextResponse } from "next/server";
import { ALL_SOURCES, COUNTRIES, getTrends, type Country, type SourceKey } from "@/lib/trends";

// GET /api/trends — the JSON feed. Full data as an array.
//   ?country=US | GB | AU   (default: all three)
//   ?source=youtube | google-trends | x-trends | google-news | wikipedia | hacker-news
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const countryRaw = params.get("country")?.toUpperCase();
  const sourceRaw = params.get("source")?.toLowerCase();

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

  const data = await getTrends({
    country: countryRaw as Country | undefined,
    source: sourceRaw as SourceKey | undefined,
  });
  return NextResponse.json(data);
}
