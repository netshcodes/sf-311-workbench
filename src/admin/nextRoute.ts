import type { NextRequest, NextResponse } from "next/server";
import { toNextResponse } from "../auth/nextRoute";
import type { SessionUser } from "../auth/types";
import type { AdminApiRequest, AdminHandler } from "./http";

export async function handleAdminRoute(
  req: NextRequest,
  handler: AdminHandler,
  options: {
    user: SessionUser | null;
    userId?: string;
    parseJsonBody?: boolean;
  },
): Promise<NextResponse> {
  const url = new URL(req.url);
  const request: AdminApiRequest = {
    user: options.user,
    userId: options.userId,
    origin: req.headers.get("origin"),
    expectedOrigin: url.origin,
    secFetchSite: req.headers.get("sec-fetch-site"),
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
