import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AUTH_ROUTES } from "@/auth/routes";
import { getCurrentUser } from "@/auth/server";
import { LoginForm } from "./LoginForm";

export const metadata: Metadata = {
  title: "Sign in — SF 311 Workbench",
};
export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const user = await getCurrentUser();
  if (user) redirect(AUTH_ROUTES.dispatch);

  return (
    <section className="auth-card" aria-labelledby="login-title">
      <p className="auth-kicker">Secure access</p>
      <h1 id="login-title" className="auth-title">
        Sign in
      </h1>
      <p className="auth-subtitle">
        Sign in to triage, dispatch, and track San Francisco 311 incidents.
      </p>
      <LoginForm />
      <p className="auth-switch">
        Need an account? <Link href={AUTH_ROUTES.signup}>Create one</Link>
      </p>
      <div className="recruiter">
        <p>
          Are you a recruiter? <Link href="/demo">Try demo mode →</Link>
        </p>
        <span>Explore sample incidents without an account.</span>
        <Link href="/about">How it’s built</Link>
      </div>
    </section>
  );
}
