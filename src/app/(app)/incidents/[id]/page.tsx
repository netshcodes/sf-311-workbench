import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { dispatchAccessForRole } from "@/auth/nav";
import { AUTH_ROUTES } from "@/auth/routes";
import { getCurrentUser } from "@/auth/server";
import { getIncidentDetail } from "@/db/incidents";
import {
  buildIncidentDetailView,
  isIncidentId,
  PRIORITY_LABELS,
} from "@/domain/incidents";

export const metadata: Metadata = { title: "Incident — SF 311 Workbench" };
export const dynamic = "force-dynamic";

export default async function IncidentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect(AUTH_ROUTES.login);

  const { id } = await params;
  if (!isIncidentId(id)) notFound();

  const view = buildIncidentDetailView(await getIncidentDetail(id), new Date());
  if (!view) notFound();

  const { canTriage } = dispatchAccessForRole(user.role);
  const { incident, cases, events, slaBreached } = view;

  return (
    <main className="page-shell">
      <Link className="back-link" href={AUTH_ROUTES.incidents}>
        ← Back to incidents
      </Link>

      <header className="page-head">
        <p className="page-kicker">Incident record</p>
        <h1 className="page-title">{incident.category}</h1>
        <p className="page-subtitle">
          <span className="cell-mono">{incident.id}</span>
          <span>Version v{incident.version}</span>
        </p>
        {!canTriage && (
          <p className="readonly-note">
            Read-only access — VIEWER role. Triage changes require DISPATCHER or
            ADMIN.
          </p>
        )}
      </header>

      {incident.syncConflict && (
        <div className="error-banner" role="alert">
          {incident.conflictReason ?? "Sync conflict flagged"}
        </div>
      )}

      <section className="detail-card">
        <h2 className="detail-section-title">Summary</h2>
        <dl className="detail-grid">
          <div>
            <dt>Status</dt>
            <dd>
              <span
                className={`badge ${incident.triageStatus === "DISPATCHED" ? "dispatched" : ""}`}
              >
                {incident.triageStatus}
              </span>
            </dd>
          </div>
          <div>
            <dt>Priority</dt>
            <dd>{PRIORITY_LABELS[incident.priority]}</dd>
          </div>
          <div>
            <dt>Assigned crew</dt>
            <dd>{incident.assignedCrew ?? "Unassigned"}</dd>
          </div>
          <div>
            <dt>SLA due</dt>
            <dd>
              {new Date(incident.slaDueAt).toLocaleString()}
              {slaBreached && (
                <>
                  {" "}
                  <span className="badge breach">SLA BREACH</span>
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Sync conflict</dt>
            <dd>{incident.syncConflict ? "Flagged" : "Clear"}</dd>
          </div>
          <div>
            <dt>Coordinates</dt>
            <dd>
              {incident.lat.toFixed(5)}, {incident.lng.toFixed(5)}
            </dd>
          </div>
          <div>
            <dt>Created</dt>
            <dd>{new Date(incident.createdAt).toLocaleString()}</dd>
          </div>
          <div>
            <dt>Updated</dt>
            <dd>{new Date(incident.updatedAt).toLocaleString()}</dd>
          </div>
        </dl>
        <div className="detail-actions">
          <Link className="btn btn-link" href={AUTH_ROUTES.dispatch}>
            {canTriage ? "Open in Dispatch" : "View on Dispatch map"}
          </Link>
          <Link className="btn-secondary" href={AUTH_ROUTES.incidents}>
            All incidents
          </Link>
        </div>
      </section>

      <section className="detail-card">
        <h2 className="detail-section-title">
          Linked 311 Cases ({cases.length})
        </h2>
        {cases.length === 0 ? (
          <div className="empty-state">
            <p>No linked 311 cases yet.</p>
          </div>
        ) : (
          <div className="timeline">
            {cases.map((c) => (
              <div className="case-card" key={c.serviceRequestId}>
                <div className="case-head">
                  #{c.serviceRequestId}{" "}
                  <span className="badge">{c.cityStatus}</span>
                  {c.locked ? (
                    <span className="badge conflict">LOCKED</span>
                  ) : null}
                </div>
                <div>{c.address ?? "No address"}</div>
                <div>
                  {c.category}
                  {c.subtype ? ` · ${c.subtype}` : ""}
                </div>
                <div>District {c.district ?? "—"}</div>
                <div>Requested {new Date(c.requestedAt).toLocaleString()}</div>
                <div>Source {c.assignmentSource}</div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="detail-card">
        <h2 className="detail-section-title">
          Incident Timeline ({events.length})
        </h2>
        <p className="detail-note">Audit trail is append-only.</p>
        {events.length === 0 ? (
          <div className="empty-state">
            <p>No events recorded yet.</p>
          </div>
        ) : (
          <div className="timeline">
            {events.map((ev) => (
              <div
                className={`timeline-row ${ev.eventType === "SYNC_CONFLICT" ? "conflict" : ""}`}
                key={ev.id}
              >
                <div className="timeline-head">
                  {ev.eventType} · {ev.actor}
                </div>
                <div className="timeline-summary">{ev.summary}</div>
                <div className="timeline-meta">
                  {new Date(ev.createdAt).toLocaleString()}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
