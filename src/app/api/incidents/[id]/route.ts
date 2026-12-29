import type { NextRequest } from "next/server";
import { toAuthErrorResult } from "@/auth/http";
import { toNextResponse } from "@/auth/nextRoute";
import { requirePermission } from "@/auth/policy";
import { getCurrentUserFromRequest } from "@/auth/server";
import { incidentHttp } from "@/incidents/runtime";
import { handleIncidentRoute } from "@/incidents/nextRoute";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = requirePermission(
      await getCurrentUserFromRequest(req),
      "incidents:read",
    );
    const { id } = await context.params;
    return await handleIncidentRoute(req, incidentHttp.get, {
      user,
      incidentId: id,
    });
  } catch (err) {
    return toNextResponse(toAuthErrorResult(err));
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = requirePermission(
      await getCurrentUserFromRequest(req),
      "incidents:update",
    );
    const { id } = await context.params;
    return await handleIncidentRoute(req, incidentHttp.update, {
      user,
      incidentId: id,
      parseJsonBody: true,
    });
  } catch (err) {
    return toNextResponse(toAuthErrorResult(err));
  }
}
