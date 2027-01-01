import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { authService } from "./runtime";
import { SESSION_COOKIE_NAME } from "./session";
import type { PublicUser } from "./service";

/** Server Component / Layout helper: live authenticated user, or null (never throws for bad/revoked/expired/inactive sessions). */
export async function getCurrentUser(): Promise<PublicUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value ?? null;
  if (!token) return null;
  return authService.resolveUser(token);
}

/** Route Handler helper: live authenticated user from the NextRequest session cookie, or null. */
export async function getCurrentUserFromRequest(
  req: NextRequest,
): Promise<PublicUser | null> {
  const token = req.cookies.get(SESSION_COOKIE_NAME)?.value ?? null;
  if (!token) return null;
  return authService.resolveUser(token);
}
