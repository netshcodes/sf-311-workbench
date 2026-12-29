"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { AUTH_ROUTES } from "@/auth/routes";
import { ROLES, type Role } from "@/auth/types";
import {
  EMPTY_ADMIN_USER_FILTERS,
  describeRoleAuditAction,
  describeRoleAuditChange,
  filterAdminUsers,
  requiresDemotionConfirmation,
  summarizeAdminUsers,
  type AdminUserFilters,
  type AdminUserView,
  type RoleAuditView,
} from "@/domain/admin";

const POLL_INTERVAL_MS = 15000;

interface ConfirmState {
  userId: string;
  kind: "deactivate" | "demote" | "revoke";
}

interface RowErrorState {
  userId: string;
  message: string;
}

interface AdminUsersResponse {
  error?: string;
  code?: string;
  users?: AdminUserView[];
  audit?: RoleAuditView[];
  auditLimit?: number;
  user?: AdminUserView;
  revokedSessions?: number;
  revokedCount?: number;
  targetEmail?: string;
}

export default function AdminUsersClient(props: {
  currentUserId: string;
  initialUsers: AdminUserView[];
  initialAudit: RoleAuditView[];
}) {
  const { currentUserId, initialUsers, initialAudit } = props;
  const router = useRouter();

  const [users, setUsers] = useState<AdminUserView[]>(initialUsers);
  const [audit, setAudit] = useState<RoleAuditView[]>(initialAudit);
  const [filters, setFilters] = useState<AdminUserFilters>(
    EMPTY_ADMIN_USER_FILTERS,
  );
  const [roleDrafts, setRoleDrafts] = useState<Record<string, Role>>(() =>
    Object.fromEntries(
      initialUsers.map((u) => [u.id, u.role] as [string, Role]),
    ),
  );
  const [pending, setPending] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [rowError, setRowError] = useState<RowErrorState | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);

  const filtered = useMemo(
    () => filterAdminUsers(users, filters),
    [users, filters],
  );
  const summary = summarizeAdminUsers(users);

  async function refresh({ silent }: { silent: boolean }): Promise<void> {
    if (!silent) setRefreshing(true);
    try {
      const res = await fetch("/api/admin/users", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (res.status === 401) {
        router.replace(AUTH_ROUTES.login);
        router.refresh();
        return;
      }
      if (res.status === 403) {
        router.replace(AUTH_ROUTES.dispatch);
        router.refresh();
        return;
      }
      if (!res.ok) {
        if (!silent) {
          setBannerError("Unable to refresh. Please try again.");
        }
        return;
      }
      const data = (await res.json()) as AdminUsersResponse;
      const nextUsers = Array.isArray(data.users) ? data.users : [];
      const nextAudit = Array.isArray(data.audit) ? data.audit : [];
      setUsers(nextUsers);
      setAudit(nextAudit);
      setRoleDrafts(
        Object.fromEntries(
          nextUsers.map((u) => [u.id, u.role] as [string, Role]),
        ),
      );
      setLastRefreshedAt(new Date().toLocaleTimeString());
      if (!silent) setBannerError(null);
    } catch {
      if (!silent) {
        setBannerError("Unable to refresh. Please try again.");
      }
    } finally {
      if (!silent) setRefreshing(false);
    }
  }

  useEffect(() => {
    function poll() {
      if (document.visibilityState === "visible") {
        void refresh({ silent: true });
      }
    }
    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        void refresh({ silent: true });
      }
    }
    const interval = window.setInterval(poll, POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
    // refresh only closes over stable setters and router, so mounting once is safe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function applyPatch(
    userId: string,
    body: { role?: Role; isActive?: boolean },
    successNotice: string,
  ): Promise<void> {
    if (pending) return;
    setPending(`${userId}:${body.role !== undefined ? "role" : "active"}`);
    setRowError(null);
    setBannerError(null);
    setNotice(null);
    setConfirm(null);
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
      let data: AdminUsersResponse | null = null;
      try {
        data = (await res.json()) as AdminUsersResponse;
      } catch {
        data = null;
      }
      if (res.status === 401) {
        router.replace(AUTH_ROUTES.login);
        router.refresh();
        return;
      }
      if (!res.ok) {
        let message: string;
        if (res.status === 403) {
          message = "You do not have permission to manage users.";
        } else if (res.status === 409) {
          message =
            data?.error ?? "Cannot demote or deactivate the last active ADMIN";
        } else if (res.status === 404) {
          message = data?.error ?? "User not found";
        } else {
          message = data?.error ?? "Unable to update user.";
        }
        setRowError({ userId, message });
        return;
      }
      const updatedUser = data?.user;
      if (!updatedUser) {
        setRowError({
          userId,
          message: data?.error ?? "Unable to update user.",
        });
        return;
      }
      if (userId === currentUserId) {
        if (!updatedUser.isActive) {
          router.replace(AUTH_ROUTES.login);
          router.refresh();
          return;
        }
        if (updatedUser.role !== "ADMIN") {
          router.replace(AUTH_ROUTES.dispatch);
          router.refresh();
          return;
        }
      }
      setUsers((prev) =>
        prev.map((u) => (u.id === userId ? updatedUser : u)),
      );
      setNotice(successNotice);
      setPending(null);
      await refresh({ silent: true });
    } catch {
      setRowError({
        userId,
        message: "Network error. Please try again.",
      });
    } finally {
      setPending(null);
    }
  }

  async function revokeSessions(userId: string, email: string): Promise<void> {
    if (pending) return;
    setPending(`${userId}:revoke`);
    setRowError(null);
    setBannerError(null);
    setNotice(null);
    setConfirm(null);
    try {
      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(userId)}/revoke-sessions`,
        {
          method: "POST",
          credentials: "same-origin",
        },
      );
      let data: AdminUsersResponse | null = null;
      try {
        data = (await res.json()) as AdminUsersResponse;
      } catch {
        data = null;
      }
      if (res.status === 401) {
        router.replace(AUTH_ROUTES.login);
        router.refresh();
        return;
      }
      if (!res.ok) {
        let message: string;
        if (res.status === 403) {
          message = "You do not have permission to manage users.";
        } else if (res.status === 404) {
          message = data?.error ?? "User not found";
        } else {
          message = data?.error ?? "Unable to revoke sessions.";
        }
        setRowError({ userId, message });
        return;
      }
      if (userId === currentUserId) {
        router.replace(AUTH_ROUTES.login);
        router.refresh();
        return;
      }
      setNotice(`Revoked ${data?.revokedCount ?? 0} session(s) for ${email}.`);
      setPending(null);
      await refresh({ silent: true });
    } catch {
      setRowError({
        userId,
        message: "Network error. Please try again.",
      });
    } finally {
      setPending(null);
    }
  }

  return (
    <main className="page-shell">
      <header className="page-head">
        <p className="page-kicker">Administration</p>
        <h1 className="page-title">User access</h1>
        <p className="page-subtitle">
          Manage roles, account status, and sessions. Changes take effect
          immediately.
        </p>
      </header>

      <dl className="detail-grid admin-summary">
        <div>
          <dt>Total users</dt>
          <dd>{summary.total}</dd>
        </div>
        <div>
          <dt>Active</dt>
          <dd>{summary.active}</dd>
        </div>
        <div>
          <dt>Inactive</dt>
          <dd>{summary.inactive}</dd>
        </div>
        <div>
          <dt>Admins</dt>
          <dd>
            {summary.admins}{" "}
            <span className="detail-note">
              ({summary.activeAdmins} active)
            </span>
          </dd>
        </div>
        <div>
          <dt>Active sessions</dt>
          <dd>{summary.activeSessions}</dd>
        </div>
      </dl>

      {bannerError && (
        <div className="error-banner" role="alert">
          {bannerError}
        </div>
      )}
      {notice && (
        <p className="admin-notice" role="status" aria-live="polite">
          {notice}
        </p>
      )}

      <section className="filter-card" aria-label="Filter users">
        <div className="filter-row">
          <label className="field grow" htmlFor="admin-search">
            Search
            <input
              id="admin-search"
              type="search"
              value={filters.q}
              onChange={(event) =>
                setFilters((prev) => ({ ...prev, q: event.target.value }))
              }
              placeholder="name@sfgov.org"
            />
          </label>

          <label className="field" htmlFor="admin-role-filter">
            Role
            <select
              id="admin-role-filter"
              value={filters.role}
              onChange={(event) =>
                setFilters((prev) => ({
                  ...prev,
                  role: event.target.value as Role | "ALL",
                }))
              }
            >
              <option value="ALL">All roles</option>
              {ROLES.map((role) => (
                <option key={role} value={role}>
                  {role}
                </option>
              ))}
            </select>
          </label>

          <label className="field" htmlFor="admin-status-filter">
            Status
            <select
              id="admin-status-filter"
              value={filters.status}
              onChange={(event) =>
                setFilters((prev) => ({
                  ...prev,
                  status: event.target.value as AdminUserFilters["status"],
                }))
              }
            >
              <option value="ALL">All statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
            </select>
          </label>

          <div className="filter-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setFilters(EMPTY_ADMIN_USER_FILTERS)}
            >
              Reset
            </button>
          </div>
        </div>
        <p className="detail-note">
          Showing {filtered.length} of {users.length} user(s).
        </p>
      </section>

      <section className="table-card" aria-label="Users">
        {filtered.length === 0 ? (
          <div className="empty-state">
            <p>No users match these filters.</p>
          </div>
        ) : (
          <div className="table-scroll">
            <table className="incidents-table admin-table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Sessions</th>
                  <th>Last login</th>
                  <th>Created</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((u) => {
                  const draft = roleDrafts[u.id] ?? u.role;
                  const rowPending = pending !== null;
                  return (
                    <tr key={u.id}>
                      <td>
                        <div className="cell-primary">
                          {u.email}
                          {u.id === currentUserId && (
                            <span className="admin-self-tag">You</span>
                          )}
                        </div>
                        <div className="cell-sub">
                          <span className="cell-mono">{u.id.slice(0, 8)}</span>
                        </div>
                      </td>
                      <td>
                        <span
                          className={`role-badge role-${u.role.toLowerCase()}`}
                        >
                          {u.role}
                        </span>
                      </td>
                      <td>
                        {u.isActive ? (
                          <span className="badge dispatched">Active</span>
                        ) : (
                          <span className="badge breach">Inactive</span>
                        )}
                      </td>
                      <td>
                        <div>{u.activeSessionCount} active</div>
                        <div className="cell-sub">
                          {u.lastSessionAt
                            ? new Date(u.lastSessionAt).toLocaleString()
                            : "No sessions"}
                        </div>
                      </td>
                      <td>
                        {u.lastLoginAt
                          ? new Date(u.lastLoginAt).toLocaleString()
                          : "Never"}
                      </td>
                      <td>{new Date(u.createdAt).toLocaleDateString()}</td>
                      <td>
                        <div className="admin-row-actions">
                          <select
                            className="admin-role-select"
                            aria-label={`Role for ${u.email}`}
                            value={draft}
                            disabled={rowPending}
                            onChange={(event) =>
                              setRoleDrafts((prev) => ({
                                ...prev,
                                [u.id]: event.target.value as Role,
                              }))
                            }
                          >
                            {ROLES.map((role) => (
                              <option key={role} value={role}>
                                {role}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            className="btn btn-compact"
                            disabled={rowPending || draft === u.role}
                            onClick={() => {
                              if (
                                requiresDemotionConfirmation(u.role, draft)
                              ) {
                                setConfirm({ userId: u.id, kind: "demote" });
                              } else {
                                void applyPatch(
                                  u.id,
                                  { role: draft },
                                  `Role updated for ${u.email}.`,
                                );
                              }
                            }}
                          >
                            Update role
                          </button>

                          {u.isActive ? (
                            <button
                              type="button"
                              className="btn btn-compact btn-danger"
                              disabled={rowPending}
                              onClick={() =>
                                setConfirm({ userId: u.id, kind: "deactivate" })
                              }
                            >
                              Deactivate
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn-secondary btn-compact"
                              disabled={rowPending}
                              onClick={() =>
                                void applyPatch(
                                  u.id,
                                  { isActive: true },
                                  `User ${u.email} activated.`,
                                )
                              }
                            >
                              Activate
                            </button>
                          )}

                          <button
                            type="button"
                            className="btn-secondary btn-compact"
                            disabled={rowPending}
                            onClick={() =>
                              setConfirm({ userId: u.id, kind: "revoke" })
                            }
                          >
                            Revoke sessions
                          </button>

                          {rowError?.userId === u.id && (
                            <div
                              className="error-banner admin-row-error"
                              role="alert"
                            >
                              {rowError.message}
                            </div>
                          )}

                          {confirm?.userId === u.id && (
                            <div className="confirm-box" role="group">
                              {confirm.kind === "deactivate" && (
                                <>
                                  <span>
                                    Deactivate {u.email}? Their active sessions
                                    are revoked immediately.
                                  </span>
                                  <button
                                    type="button"
                                    className="btn btn-compact btn-danger"
                                    disabled={rowPending}
                                    onClick={() =>
                                      void applyPatch(
                                        u.id,
                                        { isActive: false },
                                        `User ${u.email} deactivated and sessions revoked.`,
                                      )
                                    }
                                  >
                                    Confirm deactivate
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-secondary btn-compact"
                                    disabled={rowPending}
                                    onClick={() => setConfirm(null)}
                                  >
                                    Cancel
                                  </button>
                                </>
                              )}

                              {confirm.kind === "demote" && (
                                <>
                                  <span>
                                    {`Change ${u.email}'s role to ${draft}? They lose admin access immediately.`}
                                  </span>
                                  <button
                                    type="button"
                                    className="btn btn-compact"
                                    disabled={rowPending}
                                    onClick={() =>
                                      void applyPatch(
                                        u.id,
                                        { role: draft },
                                        `Role updated for ${u.email}.`,
                                      )
                                    }
                                  >
                                    Confirm role change
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-secondary btn-compact"
                                    disabled={rowPending}
                                    onClick={() => setConfirm(null)}
                                  >
                                    Cancel
                                  </button>
                                </>
                              )}

                              {confirm.kind === "revoke" && (
                                <>
                                  <span>
                                    Revoke all sessions for {u.email}? They will
                                    need to sign in again.
                                  </span>
                                  <button
                                    type="button"
                                    className="btn btn-compact btn-danger"
                                    disabled={rowPending}
                                    onClick={() =>
                                      void revokeSessions(u.id, u.email)
                                    }
                                  >
                                    Confirm revoke
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-secondary btn-compact"
                                    disabled={rowPending}
                                    onClick={() => setConfirm(null)}
                                  >
                                    Cancel
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="detail-card" aria-label="Role audit log">
        <div className="admin-refresh-row">
          <h2 className="detail-section-title">Role &amp; access audit log</h2>
          <button
            type="button"
            className="btn-secondary"
            disabled={refreshing}
            onClick={() => void refresh({ silent: false })}
          >
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
        <p className="detail-note">
          {`Append-only. Newest first. Refreshes automatically every 15 seconds${
            lastRefreshedAt ? ` · Last refreshed ${lastRefreshedAt}` : ""
          }.`}
        </p>
        {audit.length === 0 ? (
          <div className="empty-state">
            <p>No audit entries yet.</p>
          </div>
        ) : (
          <div className="timeline">
            {audit.map((e) => (
              <div
                key={e.id}
                className={`timeline-row ${
                  e.action === "USER_DEACTIVATED" ||
                  e.action === "SESSIONS_REVOKED"
                    ? "audit-danger"
                    : ""
                }`}
              >
                <div className="timeline-head">
                  {describeRoleAuditAction(e.action)} · {e.targetEmail}
                </div>
                <div className="timeline-summary">
                  <span className="audit-actor">Actor: {e.actorEmail}</span> ·{" "}
                  <span className="audit-change">
                    {describeRoleAuditChange(e)}
                  </span>
                </div>
                <div className="timeline-meta">
                  {new Date(e.createdAt).toLocaleString()}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
