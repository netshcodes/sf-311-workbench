import { AuthError } from "../../auth/errors";
import { assertCanChangeUserAccess } from "../../auth/policy";
import {
  createSessionService,
  type SessionService,
  type SessionStore,
  type SessionWithUser,
} from "../../auth/session";
import type {
  AuthUser,
  Role,
  RoleAuditAction,
  RoleAuditEntry,
  SessionRecord,
  SessionUser,
} from "../../auth/types";
import {
  isUserId,
  type AdminAccessMutation,
  type AdminAccessMutationResult,
  type AdminSessionRevocation,
  type AdminSessionRevocationResult,
  type AdminUserRecord,
} from "../../domain/admin";
import {
  createAdminHttpHandlers,
  type AdminApiRequest,
  type AdminHttpHandlers,
  type AdminRepository,
} from "../http";

export const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
export const ADMIN2_ID = "22222222-2222-4222-8222-222222222222";
export const VIEWER_ID = "33333333-3333-4333-8333-333333333333";
export const DISPATCHER_ID = "44444444-4444-4444-8444-444444444444";
export const UNKNOWN_ID = "99999999-9999-4999-8999-999999999999";

export const ADMIN_USER: SessionUser = {
  id: ADMIN_ID,
  email: "admin@sfgov.org",
  role: "ADMIN",
};
export const ADMIN2_USER: SessionUser = {
  id: ADMIN2_ID,
  email: "admin2@sfgov.org",
  role: "ADMIN",
};
export const VIEWER_USER: SessionUser = {
  id: VIEWER_ID,
  email: "viewer@sfgov.org",
  role: "VIEWER",
};
export const DISPATCHER_USER: SessionUser = {
  id: DISPATCHER_ID,
  email: "dispatcher@sfgov.org",
  role: "DISPATCHER",
};

interface FakeSessionRow extends SessionRecord {
  userAgent: string | null;
  ipAddress: string | null;
}

export interface SeedUserInput {
  id: string;
  email: string;
  role?: Role;
  isActive?: boolean;
  createdAt?: Date;
  lastLoginAt?: Date | null;
  activeSessions?: number;
}

export interface SeedSessionInput {
  userId: string;
  createdAt?: Date;
  expiresAt?: Date;
  revokedAt?: Date | null;
}

export interface SeedAuditInput {
  action: RoleAuditAction;
  actorEmail?: string;
  targetEmail?: string;
  createdAt?: Date;
  oldRole?: Role | null;
  newRole?: Role | null;
  oldIsActive?: boolean | null;
  newIsActive?: boolean | null;
  actorUserId?: string | null;
  targetUserId?: string | null;
}

const ONE_HOUR_MS = 60 * 60 * 1000;

function copySession(row: FakeSessionRow): SessionRecord {
  return {
    id: row.id,
    userId: row.userId,
    tokenHash: row.tokenHash,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
  };
}

function copyAudit(entry: RoleAuditEntry): RoleAuditEntry {
  return { ...entry };
}

export class FakeAdminRepository implements AdminRepository, SessionStore {
  users = new Map<string, AuthUser>();
  sessions: FakeSessionRow[] = [];
  audit: RoleAuditEntry[] = [];
  listCalls = 0;
  listAuditLimits: number[] = [];
  updateCalls: AdminAccessMutation[] = [];
  revokeCalls: AdminSessionRevocation[] = [];
  private readonly clock: () => Date;
  private sessionSequence = 0;
  private tokenSequence = 0;
  private auditSequence = 0;

  constructor(now: () => Date = () => new Date()) {
    this.clock = now;
  }

  seedUser(input: SeedUserInput): AuthUser {
    const createdAt = input.createdAt ?? this.clock();
    const user: AuthUser = {
      id: input.id,
      email: input.email,
      role: input.role ?? "VIEWER",
      isActive: input.isActive ?? true,
      createdAt,
      updatedAt: createdAt,
      lastLoginAt: input.lastLoginAt ?? null,
    };
    this.users.set(user.id, user);
    const sessionCount = input.activeSessions ?? 0;
    for (let index = 0; index < sessionCount; index += 1) {
      this.seedSession({ userId: user.id });
    }
    return { ...user };
  }

  seedSession(input: SeedSessionInput): SessionRecord {
    const createdAt = input.createdAt ?? this.clock();
    const row: FakeSessionRow = {
      id: `session-${++this.sessionSequence}`,
      userId: input.userId,
      tokenHash: this.nextTokenHash(),
      createdAt,
      expiresAt: input.expiresAt ?? new Date(createdAt.getTime() + ONE_HOUR_MS),
      revokedAt: input.revokedAt ?? null,
      userAgent: null,
      ipAddress: null,
    };
    this.sessions.push(row);
    return copySession(row);
  }

  seedAudit(input: SeedAuditInput): RoleAuditEntry {
    const entry: RoleAuditEntry = {
      id: ++this.auditSequence,
      actorUserId: input.actorUserId ?? null,
      actorEmail: input.actorEmail ?? "admin@sfgov.org",
      targetUserId: input.targetUserId ?? null,
      targetEmail: input.targetEmail ?? "target@sfgov.org",
      action: input.action,
      oldRole: input.oldRole ?? null,
      newRole: input.newRole ?? null,
      oldIsActive: input.oldIsActive ?? null,
      newIsActive: input.newIsActive ?? null,
      createdAt: input.createdAt ?? this.clock(),
    };
    this.audit.push(entry);
    return copyAudit(entry);
  }

  getUser(id: string): AuthUser | undefined {
    return this.users.get(id);
  }

  activeSessionsOf(userId: string): SessionRecord[] {
    const now = this.clock().getTime();
    return this.sessions
      .filter(
        (row) =>
          row.userId === userId &&
          row.revokedAt === null &&
          row.expiresAt.getTime() > now,
      )
      .map(copySession);
  }

  allSessionsOf(userId: string): SessionRecord[] {
    return this.sessions
      .filter((row) => row.userId === userId)
      .map(copySession);
  }

  private nextTokenHash(): string {
    this.tokenSequence += 1;
    return this.tokenSequence.toString(16).padStart(64, "0");
  }

  private toRecord(user: AuthUser, now: Date): AdminUserRecord {
    const userSessions = this.sessions.filter((row) => row.userId === user.id);
    const activeSessionCount = userSessions.filter(
      (row) =>
        row.revokedAt === null && row.expiresAt.getTime() > now.getTime(),
    ).length;
    let lastSessionAt: Date | null = null;
    for (const row of userSessions) {
      if (
        lastSessionAt === null ||
        row.createdAt.getTime() > lastSessionAt.getTime()
      ) {
        lastSessionAt = row.createdAt;
      }
    }
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      isActive: user.isActive,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      lastLoginAt: user.lastLoginAt,
      activeSessionCount,
      lastSessionAt,
    };
  }

  private appendAudit(entry: {
    actorUserId: string;
    actorEmail: string;
    targetUserId: string;
    targetEmail: string;
    action: RoleAuditAction;
    oldRole: Role;
    newRole: Role;
    oldIsActive: boolean;
    newIsActive: boolean;
    createdAt: Date;
  }): void {
    this.audit.push({ id: ++this.auditSequence, ...entry });
  }

  private revokeSessionsOf(userId: string, now: Date): number {
    let count = 0;
    for (const row of this.sessions) {
      if (row.userId === userId && row.revokedAt === null) {
        row.revokedAt = now;
        count += 1;
      }
    }
    return count;
  }

  // AdminRepository

  async listAdminUsers(): Promise<AdminUserRecord[]> {
    this.listCalls += 1;
    const now = this.clock();
    return [...this.users.values()]
      .sort((a, b) => {
        const delta = a.createdAt.getTime() - b.createdAt.getTime();
        if (delta !== 0) return delta;
        if (a.id < b.id) return -1;
        if (a.id > b.id) return 1;
        return 0;
      })
      .map((user) => this.toRecord(user, now));
  }

  async listRoleAudit(limit: number): Promise<RoleAuditEntry[]> {
    this.listAuditLimits.push(limit);
    const safe = Number.isFinite(limit) ? Math.trunc(limit) : 100;
    const clamped = Math.max(1, Math.min(200, safe));
    return [...this.audit]
      .sort((a, b) => {
        const delta = b.createdAt.getTime() - a.createdAt.getTime();
        if (delta !== 0) return delta;
        return b.id - a.id;
      })
      .slice(0, clamped)
      .map(copyAudit);
  }

  async updateUserAccess(
    input: AdminAccessMutation,
  ): Promise<AdminAccessMutationResult> {
    this.updateCalls.push({ ...input });
    if (!isUserId(input.targetUserId)) throw new AuthError("USER_NOT_FOUND");
    const target = this.users.get(input.targetUserId);
    if (!target) throw new AuthError("USER_NOT_FOUND");
    const now = input.now ?? this.clock();

    const oldRole = target.role;
    const oldIsActive = target.isActive;
    const nextRole = input.role ?? oldRole;
    const nextIsActive = input.isActive ?? oldIsActive;

    if (nextRole === oldRole && nextIsActive === oldIsActive) {
      return { user: this.toRecord(target, now), revokedSessions: 0 };
    }

    let activeAdminCount = 0;
    for (const user of this.users.values()) {
      if (user.role === "ADMIN" && user.isActive) activeAdminCount += 1;
    }

    assertCanChangeUserAccess({
      target: { role: oldRole, isActive: oldIsActive },
      next: { role: nextRole, isActive: nextIsActive },
      activeAdminCount,
    });

    target.role = nextRole;
    target.isActive = nextIsActive;
    target.updatedAt = now;

    if (nextRole !== oldRole) {
      this.appendAudit({
        actorUserId: input.actorUserId,
        actorEmail: input.actorEmail,
        targetUserId: target.id,
        targetEmail: target.email,
        action: "ROLE_CHANGED",
        oldRole,
        newRole: nextRole,
        oldIsActive,
        newIsActive: nextIsActive,
        createdAt: now,
      });
    }

    if (nextIsActive !== oldIsActive) {
      this.appendAudit({
        actorUserId: input.actorUserId,
        actorEmail: input.actorEmail,
        targetUserId: target.id,
        targetEmail: target.email,
        action: nextIsActive ? "USER_ACTIVATED" : "USER_DEACTIVATED",
        oldRole: nextRole,
        newRole: nextRole,
        oldIsActive,
        newIsActive: nextIsActive,
        createdAt: now,
      });
    }

    let revokedSessions = 0;
    if (oldIsActive && !nextIsActive) {
      revokedSessions = this.revokeSessionsOf(target.id, now);
      if (revokedSessions > 0) {
        this.appendAudit({
          actorUserId: input.actorUserId,
          actorEmail: input.actorEmail,
          targetUserId: target.id,
          targetEmail: target.email,
          action: "SESSIONS_REVOKED",
          oldRole: nextRole,
          newRole: nextRole,
          oldIsActive: false,
          newIsActive: false,
          createdAt: now,
        });
      }
    }

    return { user: this.toRecord(target, now), revokedSessions };
  }

  async revokeUserSessions(
    input: AdminSessionRevocation,
  ): Promise<AdminSessionRevocationResult> {
    this.revokeCalls.push({ ...input });
    if (!isUserId(input.targetUserId)) throw new AuthError("USER_NOT_FOUND");
    const target = this.users.get(input.targetUserId);
    if (!target) throw new AuthError("USER_NOT_FOUND");
    const now = input.now ?? this.clock();

    const revokedCount = this.revokeSessionsOf(target.id, now);
    this.appendAudit({
      actorUserId: input.actorUserId,
      actorEmail: input.actorEmail,
      targetUserId: target.id,
      targetEmail: target.email,
      action: "SESSIONS_REVOKED",
      oldRole: target.role,
      newRole: target.role,
      oldIsActive: target.isActive,
      newIsActive: target.isActive,
      createdAt: now,
    });
    return { targetEmail: target.email, revokedCount };
  }

  // SessionStore

  async insertSession(
    input: Parameters<SessionStore["insertSession"]>[0],
  ): Promise<SessionRecord> {
    const row: FakeSessionRow = {
      id: `session-${++this.sessionSequence}`,
      userId: input.userId,
      tokenHash: input.tokenHash,
      createdAt: input.now,
      expiresAt: input.expiresAt,
      revokedAt: null,
      userAgent: input.userAgent,
      ipAddress: input.ipAddress,
    };
    this.sessions.push(row);
    return copySession(row);
  }

  async findSessionWithUserByTokenHash(
    tokenHash: string,
  ): Promise<SessionWithUser | null> {
    const session = this.sessions.find((row) => row.tokenHash === tokenHash);
    if (!session) return null;
    const user = this.users.get(session.userId);
    if (!user) return null;
    return {
      session: copySession(session),
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        isActive: user.isActive,
      },
    };
  }

  async revokeSessionByTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<boolean> {
    const session = this.sessions.find(
      (row) => row.tokenHash === tokenHash && row.revokedAt === null,
    );
    if (!session) return false;
    session.revokedAt = now;
    return true;
  }

  async revokeAllSessionsForUser(userId: string, now: Date): Promise<number> {
    return this.revokeSessionsOf(userId, now);
  }
}

export function createAdminFixture(): {
  repo: FakeAdminRepository;
  handlers: AdminHttpHandlers;
  sessionService: SessionService;
  clock: () => Date;
  advance: (ms: number) => void;
} {
  let current = new Date("2026-01-01T00:00:00.000Z");
  const clock = () => new Date(current.getTime());
  const advance = (ms: number) => {
    current = new Date(current.getTime() + ms);
  };
  const repo = new FakeAdminRepository(clock);
  const sessionService = createSessionService({ store: repo, now: clock });
  const handlers = createAdminHttpHandlers({ repo, now: clock });
  return { repo, handlers, sessionService, clock, advance };
}

export function adminReq(
  overrides: Partial<AdminApiRequest> = {},
): AdminApiRequest {
  return {
    user: null,
    origin: null,
    expectedOrigin: "http://localhost:3000",
    secFetchSite: null,
    ...overrides,
  };
}
