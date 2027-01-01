import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AUTH_ROUTES } from "@/auth/routes";
import { getCurrentUser } from "@/auth/server";
import { SignupForm } from "./SignupForm";

export const metadata: Metadata = {
  title: "Create an account — SF 311 Workbench",
};
export const dynamic = "force-dynamic";

export default async function SignupPage() {
  const user = await getCurrentUser();
  if (user) redirect(AUTH_ROUTES.dispatch);

  return (
    <section className="auth-card" aria-labelledby="signup-title">
      <p className="auth-kicker">New account</p>
      <h1 id="signup-title" className="auth-title">
        Create an account
      </h1>
      <p className="auth-subtitle">
        New accounts start with read-only VIEWER access. An administrator can
        grant dispatch or admin permissions.
      </p>
      <SignupForm />
      <p className="auth-switch">
        Already have an account? <Link href={AUTH_ROUTES.login}>Sign in</Link>
      </p>
    </section>
  );
}
