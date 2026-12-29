import { NextRequest, NextResponse } from "next/server";
import { listIncidentsInBbox } from "@/db/incidents";
import type { TriageStatus } from "@/domain/types";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const bboxParam = searchParams.get("bbox") ?? "-122.52,37.70,-122.35,37.82"; // Default: SF
  const parts = bboxParam.split(",").map(Number);

  if (parts.length !== 4 || parts.some(Number.isNaN)) {
    return NextResponse.json(
      { error: "Invalid bbox. Use minLng,minLat,maxLng,maxLat" },
      { status: 400 },
    );
  }

  const status =
    (searchParams.get("status") as TriageStatus | null) ?? undefined;
  const incidents = await listIncidentsInBbox(
    parts as [number, number, number, number],
    { status },
  );

  return NextResponse.json({ count: incidents.length, incidents });
}
