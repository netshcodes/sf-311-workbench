import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { dispatchAccessForRole } from "@/auth/nav";
import { AUTH_ROUTES, incidentDetailPath } from "@/auth/routes";
import { getCurrentUser } from "@/auth/server";
import { listIncidents } from "@/db/incidents";
import {
  buildIncidentListQuery,
  hasActiveFilters,
  INCIDENT_LIST_LIMIT,
  isSlaBreached,
  MAX_QUERY_LENGTH,
  parseIncidentListParams,
  PRIORITIES,
  PRIORITY_LABELS,
  TRIAGE_STATUSES,
} from "@/domain/incidents";
import type { TriageStatus } from "@/domain/types";

export const metadata: Metadata = { title: "Incidents — SF 311 Workbench" };
export const dynamic = "force-dynamic";

const CHIP_STATUSES: Array<TriageStatus | "ALL"> = ["ALL", ...TRIAGE_STATUSES];

export default async function IncidentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect(AUTH_ROUTES.login);

  const filters = parseIncidentListParams(await searchParams);
  const incidents = await listIncidents(filters);
  const now = new Date();
  const { canTriage } = dispatchAccessForRole(user.role);

  return (
    <main className="page-shell">
      <header className="page-head">
        <p className="page-kicker">Operational records</p>
        <h1 className="page-title">Incidents</h1>
        <p className="page-subtitle">
          Showing {incidents.length} incident{incidents.length === 1 ? "" : "s"}{" "}
          (capped at {INCIDENT_LIST_LIMIT}), ordered by sync conflicts and SLA
          due time.
        </p>
        {!canTriage && (
          <p className="readonly-note">Read-only access — VIEWER role.</p>
        )}
      </header>

      <section className="filter-card" aria-label="Filter incidents">
        <form
          method="get"
          action={AUTH_ROUTES.incidents}
          className="filter-row"
        >
          <label className="field grow" htmlFor="incidents-q">
            Search
            <input
              id="incidents-q"
              name="q"
              type="search"
              defaultValue={filters.q ?? ""}
              maxLength={MAX_QUERY_LENGTH}
              placeholder="Address, incident ID, case ID, category, crew"
            />
          </label>

          <label className="field" htmlFor="incidents-status">
            Status
            <select
              id="incidents-status"
              name="status"
              defaultValue={filters.status ?? ""}
            >
              <option value="">All statuses</option>
              {TRIAGE_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
          </label>

          <label className="field" htmlFor="incidents-priority">
            Priority
            <select
              id="incidents-priority"
              name="priority"
              defaultValue={
                filters.priority !== null ? String(filters.priority) : ""
              }
            >
              <option value="">All priorities</option>
              {PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>
                  {PRIORITY_LABELS[priority]}
                </option>
              ))}
            </select>
          </label>

          <label className="field" htmlFor="incidents-crew">
            Crew
            <select
              id="incidents-crew"
              name="crew"
              defaultValue={filters.crew ?? ""}
            >
              <option value="">Any crew</option>
              <option value="assigned">Assigned</option>
              <option value="unassigned">Unassigned</option>
            </select>
          </label>

          <div className="filter-actions">
            <button className="btn filter-submit" type="submit">
              Apply
            </button>
            <Link className="btn-secondary" href={AUTH_ROUTES.incidents}>
              Reset
            </Link>
          </div>
        </form>

        <div className="filter-chips">
          {CHIP_STATUSES.map((status) => (
            <Link
              key={status}
              href={`${AUTH_ROUTES.incidents}${buildIncidentListQuery({
                ...filters,
                status: status === "ALL" ? null : status,
              })}`}
              className={`chip ${(filters.status ?? "ALL") === status ? "active" : ""}`}
            >
              {status}
            </Link>
          ))}
        </div>
      </section>

      <section className="table-card" aria-label="Incident results">
        {incidents.length === 0 ? (
          <div className="empty-state">
            <p>No incidents match these filters.</p>
            {hasActiveFilters(filters) ? (
              <Link className="btn-secondary" href={AUTH_ROUTES.incidents}>
                Clear filters
              </Link>
            ) : (
              <p>Incidents appear here after 311 cases are clustered.</p>
            )}
          </div>
        ) : (
          <div className="table-scroll">
            <table className="incidents-table">
              <thead>
                <tr>
                  <th>Incident</th>
                  <th>Address</th>
                  <th>Status</th>
                  <th>Priority</th>
                  <th>Crew</th>
                  <th>Cases</th>
                  <th>SLA due</th>
                  <th>View</th>
                </tr>
              </thead>
              <tbody>
                {incidents.map((inc) => {
                  const breached = isSlaBreached(inc, now);
                  return (
                    <tr key={inc.id}>
                      <td>
                        <div className="cell-primary">{inc.category}</div>
                        <div className="cell-sub">
                          <span className="cell-mono">
                            {inc.id.slice(0, 8)}
                          </span>
                          {inc.syncConflict && (
                            <span className="badge conflict">CONFLICT</span>
                          )}
                        </div>
                      </td>
                      <td>{inc.primaryAddress ?? "—"}</td>
                      <td>
                        <span
                          className={`badge ${inc.triageStatus === "DISPATCHED" ? "dispatched" : ""}`}
                        >
                          {inc.triageStatus}
                        </span>
                      </td>
                      <td>
                        {PRIORITY_LABELS[inc.priority] ?? `P${inc.priority}`}
                      </td>
                      <td>{inc.assignedCrew ?? "Unassigned"}</td>
                      <td>{inc.caseCount}</td>
                      <td>
                        <div>{new Date(inc.slaDueAt).toLocaleString()}</div>
                        {breached && (
                          <span className="badge breach">SLA BREACH</span>
                        )}
                      </td>
                      <td>
                        <Link
                          className="row-link"
                          href={incidentDetailPath(inc.id)}
                        >
                          View
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
