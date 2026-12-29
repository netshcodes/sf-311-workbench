import { redirect } from "next/navigation";
import { rootRedirectFor } from "@/auth/nav";
import { getCurrentUser } from "@/auth/server";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getCurrentUser();
  redirect(rootRedirectFor(user));
}
