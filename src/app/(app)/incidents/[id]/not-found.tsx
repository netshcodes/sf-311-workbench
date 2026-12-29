import Link from "next/link";
import { AUTH_ROUTES } from "@/auth/routes";

export default function IncidentNotFound() {
  return (
    <main className="page-shell">
      <div className="detail-card empty-state">
        <p className="page-kicker">404 · Not found</p>
        <h1 className="page-title">Incident not found</h1>
        <p className="page-subtitle">
          This incident does not exist or may have been merged into another
          record.
        </p>
        <Link className="btn-secondary" href={AUTH_ROUTES.incidents}>
          Back to incidents
        </Link>
      </div>
    </main>
  );
}
