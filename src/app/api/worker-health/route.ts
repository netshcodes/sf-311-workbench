import type { NextRequest } from "next/server";
import { AUTH_RESPONSE_HEADERS, toAuthErrorResult } from "@/auth/http";
import { toNextResponse } from "@/auth/nextRoute";
import { requirePermission } from "@/auth/policy";
import { getCurrentUserFromRequest } from "@/auth/server";
import { workerHealth } from "@/db/workerHealth";

export async function GET(req: NextRequest) {
  try {
    requirePermission(await getCurrentUserFromRequest(req), "incidents:read");
    return Response.json(await workerHealth(), {
      headers: AUTH_RESPONSE_HEADERS,
    });
  } catch (error) {
    return toNextResponse(toAuthErrorResult(error));
  }
}
