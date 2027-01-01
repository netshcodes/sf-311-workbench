import type { NextRequest, NextResponse } from "next/server";
import { toNextResponse } from "../auth/nextRoute";
import type { SessionUser } from "../auth/types";
import type { IncidentApiRequest, IncidentHandler } from "./http";

export async function handleIncidentRoute(
  req: NextRequest,
  handler: IncidentHandler,
  options: {
    user: SessionUser | null;
    incidentId?: string;
    parseJsonBody?: boolean;
  },
): Promise<NextResponse> {
  const request: IncidentApiRequest = {
    user: options.user,
    incidentId: options.incidentId,
    searchParams: new URL(req.url).searchParams,
  };
  if (options.parseJsonBody === true) {
    try {
      request.body = await req.json();
    } catch {
      request.bodyParseFailed = true;
    }
  }
  return toNextResponse(await handler(request));
}
