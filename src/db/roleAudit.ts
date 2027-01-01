import type { Pool, PoolClient } from "pg";
import type { Role, RoleAuditAction, RoleAuditEntry } from "../auth/types";
import { pool } from "./client";

export interface RoleAuditWrite {
  actorUserId: string | null;
  actorEmail: string;
  targetUserId: string | null;
  targetEmail: string;
  action: RoleAuditAction;
  oldRole: Role | null;
  newRole: Role | null;
  oldIsActive: boolean | null;
  newIsActive: boolean | null;
}

interface RoleAuditRow {
  id: string;
  actorUserId: string | null;
  actorEmail: string;
  targetUserId: string | null;
  targetEmail: string;
  action: string;
  oldRole: string | null;
  newRole: string | null;
  oldIsActive: boolean | null;
  newIsActive: boolean | null;
  createdAt: Date;
}

const AUDIT_COLUMNS = `id, actor_user_id AS "actorUserId", actor_email AS "actorEmail",
  target_user_id AS "targetUserId", target_email AS "targetEmail", action,
  old_role AS "oldRole", new_role AS "newRole",
  old_is_active AS "oldIsActive", new_is_active AS "newIsActive",
  created_at AS "createdAt"`;

function mapRoleAuditRow(row: RoleAuditRow): RoleAuditEntry {
  return {
    id: Number(row.id),
    actorUserId: row.actorUserId,
    actorEmail: row.actorEmail,
    targetUserId: row.targetUserId,
    targetEmail: row.targetEmail,
    action: row.action as RoleAuditAction,
    oldRole: row.oldRole as Role | null,
    newRole: row.newRole as Role | null,
    oldIsActive: row.oldIsActive,
    newIsActive: row.newIsActive,
    createdAt: row.createdAt,
  };
}

export async function insertRoleAudit(
  entry: RoleAuditWrite,
  db?: Pool | PoolClient,
): Promise<RoleAuditEntry> {
  const runner = db ?? pool;
  const res = await runner.query<RoleAuditRow>(
    `INSERT INTO role_audit_log
       (actor_user_id, actor_email, target_user_id, target_email, action,
        old_role, new_role, old_is_active, new_is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING ${AUDIT_COLUMNS}`,
    [
      entry.actorUserId,
      entry.actorEmail,
      entry.targetUserId,
      entry.targetEmail,
      entry.action,
      entry.oldRole,
      entry.newRole,
      entry.oldIsActive,
      entry.newIsActive,
    ],
  );
  return mapRoleAuditRow(res.rows[0]);
}

export async function listRoleAudit(
  limit: number = 100,
): Promise<RoleAuditEntry[]> {
  const safeLimit = Number.isFinite(limit) ? Math.trunc(limit) : 100;
  const clamped = Math.max(1, Math.min(200, safeLimit));
  const res = await pool.query<RoleAuditRow>(
    `SELECT ${AUDIT_COLUMNS} FROM role_audit_log
     ORDER BY created_at DESC, id DESC
     LIMIT $1`,
    [clamped],
  );
  return res.rows.map(mapRoleAuditRow);
}
