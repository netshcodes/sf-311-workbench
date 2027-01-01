import { NextRequest, NextResponse } from "next/server";
import type { AuthHandler, AuthHttpRequest, AuthHttpResult } from "./http";
import { SESSION_COOKIE_NAME } from "./session";

export function extractClientIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0].trim();
    if (first) return first.slice(0, 64);
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 64);
  return null;
}

export async function handleAuthRoute(
  req: NextRequest,
  handler: AuthHandler,
  options?: { parseJsonBody?: boolean },
): Promise<NextResponse> {
  const url = new URL(req.url);
  const request: AuthHttpRequest = {
    contentType: req.headers.get("content-type"),
    origin: req.headers.get("origin"),
    expectedOrigin: url.origin,
    secFetchSite: req.headers.get("sec-fetch-site"),
    sessionToken: req.cookies.get(SESSION_COOKIE_NAME)?.value ?? null,
    userAgent: req.headers.get("user-agent")?.slice(0, 512) ?? null,
    ipAddress: extractClientIp(req.headers),
  };

  if (options?.parseJsonBody === true) {
    try {
      request.body = await req.json();
    } catch {
      request.bodyParseFailed = true;
    }
  }

  return toNextResponse(await handler(request));
}

export function toNextResponse(result: AuthHttpResult): NextResponse {
  const headers = new Headers(result.headers);
  let res: NextResponse;

  if (result.body === undefined) {
    res = new NextResponse(null, { status: result.status, headers });
  } else {
    headers.set("Content-Type", "application/json; charset=utf-8");
    res = new NextResponse(JSON.stringify(result.body), {
      status: result.status,
      headers,
    });
  }

  if (result.setCookie) {
    res.cookies.set(
      result.setCookie.name,
      result.setCookie.value,
      result.setCookie.options,
    );
  }
  if (result.clearCookie) {
    res.cookies.set(
      result.clearCookie.name,
      result.clearCookie.value,
      result.clearCookie.options,
    );
  }

  return res;
}
