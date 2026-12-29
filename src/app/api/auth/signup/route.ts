import type { NextRequest } from "next/server";
import { createAuthHttpHandlers } from "@/auth/http";
import { handleAuthRoute } from "@/auth/nextRoute";
import { authService } from "@/auth/runtime";

const handlers = createAuthHttpHandlers({ service: authService });

export async function POST(req: NextRequest) {
  return handleAuthRoute(req, handlers.signup, { parseJsonBody: true });
}
