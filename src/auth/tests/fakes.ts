import { AuthError } from "../errors";
import {
  createAuthHttpHandlers,
  type AuthHttpHandlers,
  type AuthHttpRequest,
} from "../http";
import { hashPassword } from "../password";
import {
  createSessionService,
  type SessionService,
  type SessionStore,
  type SessionWithUser,
} from "../session";
import {
  createAuthService,
  type AuthService,
  type AuthUserRepository,
} from "../service";
import type {
  AuthUser,
  Role,
  RoleAuditAction,
  SessionRecord,
  UserRecord,
} from "../types";
import { normalizeEmail } from "../validation";

export interface FakeAuditEntry {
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

export class FakeAuthDatabase implements AuthUserRepository, SessionStore {
  users = new Map<string, UserRecord>(); // by user id
  emails = new Map<string, string>(); // normalized email -> user id
  sessions: SessionRecord[] = [];
  insertSessionCalls: Array<Parameters<SessionStore["insertSession"]>[0]> = [];
  createViewerCalls: Array<{ email: string; passwordHash: string; now: Date }> =
    [];
  updateLastLoginCalls: Array<{ userId: string; at: Date }> = [];
  audit: FakeAuditEntry[] = [];
  readonly now: () => Date;
  private userSequence = 0;
  private sessionSequence = 0;
  private passwordHashCache = new Map<string, string>();

  constructor(now: () => Date) {
    this.now = now;
  }

  /** Test helper: inserts an active (default) user with a real scrypt hash of `password`. */
  async seedUser(input: {
    email: string;
    password: string;
    role?: Role;
    isActive?: boolean;
  }): Promise<UserRecord> {
    const email = normalizeEmail(input.email);
    const passwordHash = await this.hashForSeed(input.password);
    const timestamp = this.now();
    const user: UserRecord = {
      id: `user-${++this.userSequence}`,
      email,
      passwordHash,
      role: input.role ?? "VIEWER",
      isActive: input.isActive ?? true,
      createdAt: timestamp,
      updatedAt: timestamp,
      lastLoginAt: null,
    };
    this.users.set(user.id, user);
    this.emails.set(email, user.id);
    return { ...user };
  }

  getUser(email: string): UserRecord | undefined {
    const id = this.emails.get(normalizeEmail(email));
    if (!id) return undefined;
    const user = this.users.get(id);
    return user ? { ...user } : undefined;
  }

  setRole(email: string, role: Role): void {
    this.requireUser(email).role = role;
  }

  setActive(email: string, isActive: boolean): void {
    this.requireUser(email).isActive = isActive;
  }

  // AuthUserRepository

  async findByEmail(email: string): Promise<UserRecord | null> {
    const id = this.emails.get(normalizeEmail(email));
    if (!id) return null;
    const user = this.users.get(id);
    return user ? { ...user } : null;
  }

  async createViewer(input: {
    email: string;
    passwordHash: string;
    now: Date;
  }): Promise<AuthUser> {
    this.createViewerCalls.push({
      email: input.email,
      passwordHash: input.passwordHash,
      now: input.now,
    });
    const email = normalizeEmail(input.email);
    if (this.emails.has(email)) throw new AuthError("EMAIL_TAKEN");

    const user: UserRecord = {
      id: `user-${++this.userSequence}`,
      email,
      passwordHash: input.passwordHash,
      role: "VIEWER",
      isActive: true,
      createdAt: input.now,
      updatedAt: input.now,
      lastLoginAt: null,
    };
    this.users.set(user.id, user);
    this.emails.set(email, user.id);
    this.audit.push({
      actorUserId: user.id,
      actorEmail: user.email,
      targetUserId: user.id,
      targetEmail: user.email,
      action: "SIGNUP",
      oldRole: null,
      newRole: "VIEWER",
      oldIsActive: null,
      newIsActive: true,
    });
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      isActive: user.isActive,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      lastLoginAt: user.lastLoginAt,
    };
  }

  async updateLastLogin(userId: string, at: Date): Promise<void> {
    this.updateLastLoginCalls.push({ userId, at });
    const user = this.users.get(userId);
    if (!user) return;
    user.lastLoginAt = at;
    user.updatedAt = at;
  }

  // SessionStore

  async insertSession(
    input: Parameters<SessionStore["insertSession"]>[0],
  ): Promise<SessionRecord> {
    this.insertSessionCalls.push(input);
    const session: SessionRecord = {
      id: `session-${++this.sessionSequence}`,
      userId: input.userId,
      tokenHash: input.tokenHash,
      createdAt: input.now,
      expiresAt: input.expiresAt,
      revokedAt: null,
    };
    this.sessions.push(session);
    return { ...session };
  }

  async findSessionWithUserByTokenHash(
    tokenHash: string,
  ): Promise<SessionWithUser | null> {
    const session = this.sessions.find((row) => row.tokenHash === tokenHash);
    if (!session) return null;
    const user = this.users.get(session.userId);
    if (!user) return null;
    return {
      session: { ...session },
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
    let count = 0;
    for (const session of this.sessions) {
      if (session.userId === userId && session.revokedAt === null) {
        session.revokedAt = now;
        count += 1;
      }
    }
    return count;
  }

  private requireUser(email: string): UserRecord {
    const id = this.emails.get(normalizeEmail(email));
    const user = id ? this.users.get(id) : undefined;
    if (!user) throw new Error(`FakeAuthDatabase: unknown user ${email}`);
    return user;
  }

  private async hashForSeed(password: string): Promise<string> {
    const cached = this.passwordHashCache.get(password);
    if (cached) return cached;
    const hash = await hashPassword(password);
    this.passwordHashCache.set(password, hash);
    return hash;
  }
}

export function createAuthFixture(): {
  db: FakeAuthDatabase;
  sessionService: SessionService;
  authService: AuthService;
  handlers: AuthHttpHandlers;
  getNow: () => Date;
  setNow: (next: Date) => void;
  advance: (ms: number) => void;
} {
  let clock = new Date("2026-01-01T00:00:00.000Z");
  const getNow = () => clock;
  const setNow = (next: Date) => {
    clock = new Date(next.getTime());
  };
  const advance = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };
  const db = new FakeAuthDatabase(getNow);
  const sessionService = createSessionService({ store: db, now: getNow });
  const authService = createAuthService({
    users: db,
    sessions: sessionService,
    now: getNow,
  });
  const handlers = createAuthHttpHandlers({ service: authService });
  return { db, sessionService, authService, handlers, getNow, setNow, advance };
}

export function req(overrides: Partial<AuthHttpRequest> = {}): AuthHttpRequest {
  return {
    contentType: "application/json",
    expectedOrigin: "http://localhost:3000",
    ...overrides,
  };
}
