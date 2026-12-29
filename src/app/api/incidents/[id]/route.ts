import { NextRequest, NextResponse } from "next/server";
import {
  getIncidentDetail,
  OptimisticLockError,
  updateIncident,
} from "@/db/incidents";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const detail = await getIncidentDetail(id);
  if (!detail)
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(detail);
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const body = await req.json();

  if (typeof body.version !== "number") {
    return NextResponse.json(
      { error: "version (number) is required for optimistic locking" },
      { status: 400 },
    );
  }

  try {
    const updated = await updateIncident(
      id,
      body.version,
      {
        triageStatus: body.triageStatus,
        priority: body.priority,
        assignedCrew: body.assignedCrew,
        syncConflict: body.syncConflict,
      },
      body.actor ?? "operator:web",
    );
    return NextResponse.json({ incident: updated });
  } catch (err) {
    if (err instanceof OptimisticLockError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }
}
