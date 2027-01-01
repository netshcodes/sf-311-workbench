import { AUTH_ROUTES } from "@/auth/routes";

export function ProjectBriefing(): React.JSX.Element {
  return (
    <aside className="auth-briefing" aria-labelledby="auth-briefing-title">
      <div className="auth-briefing-head">
        <p className="auth-briefing-eyebrow">Operational overview</p>
        <h2 id="auth-briefing-title" className="auth-briefing-title">
          San Francisco 311 Triage &amp; Dispatch Workbench
        </h2>
        <p className="auth-briefing-summary">
          A civic operations workbench that turns live DataSF 311 service
          requests into triage-ready incidents for San Francisco dispatch teams.
        </p>
      </div>

      <ul className="auth-capabilities" role="list">
        <li className="auth-capability">
          <h3 className="auth-capability-title">
            <span className="auth-capability-index" aria-hidden="true">
              01
            </span>
            Spatial-temporal clustering
          </h3>
          <p className="auth-capability-body">
            Ingests live DataSF 311 requests into PostGIS and clusters related
            tickets within 75 m and 48 h into operational incidents with
            category-based SLA deadlines.
          </p>
        </li>
        <li className="auth-capability">
          <h3 className="auth-capability-title">
            <span className="auth-capability-index" aria-hidden="true">
              02
            </span>
            Interactive dispatch map
          </h3>
          <p className="auth-capability-body">
            MapLibre GL workbench with viewport-based incident queues, custom
            SVG category markers, optimistic-lock triage updates, and
            append-only event timelines.
          </p>
        </li>
        <li className="auth-capability">
          <h3 className="auth-capability-title">
            <span className="auth-capability-index" aria-hidden="true">
              03
            </span>
            Zero-trust RBAC
          </h3>
          <p className="auth-capability-body">
            Database-backed opaque sessions (
            <code className="auth-code">scrypt</code> +{" "}
            <code className="auth-code">SHA-256</code>) with live role and
            revocation checks on every request (
            <code className="auth-code">VIEWER</code>,{" "}
            <code className="auth-code">DISPATCHER</code>,{" "}
            <code className="auth-code">ADMIN</code>) and anti-lockout admin
            controls.
          </p>
        </li>
      </ul>

      <div className="auth-callout">
        <h3 className="auth-callout-title">Access &amp; roles</h3>
        <p className="auth-callout-note">
          Creating an account grants immediate read-only{" "}
          <code className="auth-code">VIEWER</code> access;{" "}
          <code className="auth-code">DISPATCHER</code> and{" "}
          <code className="auth-code">ADMIN</code> roles are assigned by
          administrators.
        </p>
        <ul className="auth-roles" role="list">
          <li className="auth-role">
            <span className="auth-role-label">VIEWER</span>
            <span className="auth-role-desc">
              Read-only access to{" "}
              <code className="auth-code">{AUTH_ROUTES.dispatch}</code>,{" "}
              <code className="auth-code">{AUTH_ROUTES.incidents}</code>, and
              incident timelines.
            </span>
          </li>
          <li className="auth-role">
            <span className="auth-role-label">DISPATCHER</span>
            <span className="auth-role-desc">
              May update incident triage details and review event timelines
              across the workbench.
            </span>
          </li>
          <li className="auth-role">
            <span className="auth-role-label">ADMIN</span>
            <span className="auth-role-desc">
              Full dispatch access plus{" "}
              <code className="auth-code">{AUTH_ROUTES.adminUsers}</code> for
              role management, session revocation, and the audit feed.
            </span>
          </li>
        </ul>
      </div>

      <p className="auth-stack">
        Next.js · PostgreSQL / PostGIS · MapLibre GL · TypeScript
      </p>
    </aside>
  );
}
