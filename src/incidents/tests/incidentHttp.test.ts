import { describe, expect, it } from "vitest";
import { AuthError } from "../../auth/errors";
import { toAuthErrorResult } from "../../auth/http";
import type { Role, SessionUser } from "../../auth/types";
import type { IncidentDetail } from "../../domain/incidents";
import type { Incident, IncidentEvent } from "../../domain/types";
import {
  ADMIN_USER,
  createIncidentFixture,
  DISPATCHER_USER,
  incidentReq,
  VIEWER_USER,
  type FakeIncidentRepository,
} from "./fakes";

interface ErrorBody {
  error: string;
  code: string;
}
interface ListBody {
  count: number;
  incidents: Array<Incident & { caseCount: number }>;
}
interface UpdateBody {
  incident: Incident;
}

const INCIDENT_1 = "11111111-1111-4111-8111-111111111111";
const INCIDENT_2 = "22222222-2222-4222-8222-222222222222";
const UNKNOWN_INCIDENT = "99999999-9999-4999-8999-999999999999";

function expectNoStoreHeaders(res: { headers: Record<string, string> }): void {
  expect(res.headers["Cache-Control"]).toBe("no-store");
  expect(res.headers["X-Content-Type-Options"]).toBe("nosniff");
}

function fixtureWithIncident() {
  const fixture = createIncidentFixture();
  fixture.repo.seedIncident({ id: INCIDENT_1, category: "Streetlight" });
  return fixture;
}

function seedSampleDetail(
  repo: FakeIncidentRepository,
  id: string,
): IncidentDetail {
  const incident = repo.seedIncident({ id, category: "Streetlight" });
  const detail: IncidentDetail = {
    incident,
    cases: [
      {
        serviceRequestId: "SR-100",
        requestedAt: new Date("2026-01-01T00:00:00.000Z"),
        cityStatus: "Open",
        category: "Streetlight",
        subtype: "Out",
        address: "1 Market St",
        district: 6,
        assignmentSource: "AUTO",
        locked: null,
      },
    ],
    events: [
      {
        id: 1,
        incidentId: id,
        actor: "system:cluster",
        eventType: "CREATED",
        payload: { serviceRequestId: "SR-100" },
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ],
  };
  repo.seedDetail(detail);
  return detail;
}

describe("incident API permissions", () => {
  it("list: returns 401 for null, omitted, and undefined users without calling the repo", async () => {
    const { repo, handlers } = createIncidentFixture();
    const requests = [
      incidentReq(),
      incidentReq({ user: null }),
      incidentReq({ user: undefined as unknown as null }),
    ];
    for (const req of requests) {
      const res = await handlers.list(req);
      expect(res.status).toBe(401);
      expect(res.body).toEqual({
        error: "Authentication required",
        code: "UNAUTHENTICATED",
      });
      expectNoStoreHeaders(res);
    }
    expect(repo.listCalls).toHaveLength(0);
  });

  it("list: allows VIEWER, DISPATCHER, and ADMIN and returns seeded incidents", async () => {
    const { repo, handlers } = createIncidentFixture();
    repo.seedIncident({ id: INCIDENT_1, category: "Streetlight" });
    repo.seedIncident({ id: INCIDENT_2, category: "Pothole" });

    for (const user of [VIEWER_USER, DISPATCHER_USER, ADMIN_USER]) {
      const res = await handlers.list(incidentReq({ user }));
      expect(res.status).toBe(200);
      expectNoStoreHeaders(res);
      const body = res.body as ListBody;
      expect(body.count).toBe(2);
      expect(body.incidents.map((inc) => inc.id).sort()).toEqual([
        INCIDENT_1,
        INCIDENT_2,
      ]);
    }
    expect(repo.listCalls).toHaveLength(3);
  });

  it("get: returns 401 without a user and never calls the repo", async () => {
    const { repo, handlers } = fixtureWithIncident();
    const res = await handlers.get(
      incidentReq({ incidentId: INCIDENT_1 }),
    );
    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      error: "Authentication required",
      code: "UNAUTHENTICATED",
    });
    expectNoStoreHeaders(res);
    expect(repo.getCalls).toHaveLength(0);
  });

  it("get: allows VIEWER to read an existing detail", async () => {
    const { repo, handlers } = fixtureWithIncident();
    const detail = seedSampleDetail(repo, INCIDENT_1);
    const res = await handlers.get(
      incidentReq({ user: VIEWER_USER, incidentId: INCIDENT_1 }),
    );
    expect(res.status).toBe(200);
    expectNoStoreHeaders(res);
    expect(res.body).toEqual({
      incident: detail.incident,
      cases: detail.cases,
      events: detail.events,
    });
  });

  it("get: returns 404 for unknown, malformed, and missing ids", async () => {
    const { repo, handlers } = fixtureWithIncident();
    const unknown = await handlers.get(
      incidentReq({ user: VIEWER_USER, incidentId: UNKNOWN_INCIDENT }),
    );
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({ error: "Not found", code: "NOT_FOUND" });
    expect(repo.getCalls).toEqual([UNKNOWN_INCIDENT]);

    repo.getCalls.length = 0;
    for (const incidentId of ["not-a-uuid", undefined]) {
      const res = await handlers.get(
        incidentReq({ user: VIEWER_USER, incidentId }),
      );
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "Not found", code: "NOT_FOUND" });
    }
    expect(repo.getCalls).toHaveLength(0);
  });

  it("update: returns 401 without a user and never calls the repo", async () => {
    const { repo, handlers } = fixtureWithIncident();
    const res = await handlers.update(
      incidentReq({
        incidentId: INCIDENT_1,
        body: { version: 1, triageStatus: "TRIAGED" },
      }),
    );
    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      error: "Authentication required",
      code: "UNAUTHENTICATED",
    });
    expectNoStoreHeaders(res);
    expect(repo.updateCalls).toHaveLength(0);
  });

  it("update: returns 403 for VIEWER and leaves the incident unchanged", async () => {
    const { repo, handlers } = fixtureWithIncident();
    const res = await handlers.update(
      incidentReq({
        user: VIEWER_USER,
        incidentId: INCIDENT_1,
        body: { version: 1, triageStatus: "DISPATCHED" },
      }),
    );
    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      error: "Insufficient permissions",
      code: "FORBIDDEN",
    });
    expectNoStoreHeaders(res);
    expect(repo.updateCalls).toHaveLength(0);
    expect(repo.events).toHaveLength(0);
    expect(repo.incidents.get(INCIDENT_1)?.version).toBe(1);
    expect(repo.incidents.get(INCIDENT_1)?.triageStatus).toBe("NEW");
  });

  it("update: allows DISPATCHER and ADMIN", async () => {
    for (const user of [DISPATCHER_USER, ADMIN_USER]) {
      const { repo, handlers } = fixtureWithIncident();
      const res = await handlers.update(
        incidentReq({
          user,
          incidentId: INCIDENT_1,
          body: { version: 1, triageStatus: "TRIAGED" },
        }),
      );
      expect(res.status).toBe(200);
      expectNoStoreHeaders(res);
      expect((res.body as UpdateBody).incident.version).toBe(2);
      expect(repo.updateCalls).toHaveLength(1);
    }
  });

  it("fails closed for unknown roles on list, get, and update", async () => {
    const { repo, handlers } = fixtureWithIncident();
    const forged: SessionUser = {
      id: "user-forged",
      email: "forged@sfgov.org",
      role: "SUPERADMIN" as Role,
    };

    const listRes = await handlers.list(incidentReq({ user: forged }));
    expect(listRes.status).toBe(403);
    expect(listRes.body).toEqual({
      error: "Insufficient permissions",
      code: "FORBIDDEN",
    });

    const getRes = await handlers.get(
      incidentReq({ user: forged, incidentId: INCIDENT_1 }),
    );
    expect(getRes.status).toBe(403);
    expect(getRes.body).toEqual({
      error: "Insufficient permissions",
      code: "FORBIDDEN",
    });

    const updateRes = await handlers.update(
      incidentReq({
        user: forged,
        incidentId: INCIDENT_1,
        body: { version: 1, triageStatus: "TRIAGED" },
      }),
    );
    expect(updateRes.status).toBe(403);
    expect(updateRes.body).toEqual({
      error: "Insufficient permissions",
      code: "FORBIDDEN",
    });

    expect(repo.listCalls).toHaveLength(0);
    expect(repo.getCalls).toHaveLength(0);
    expect(repo.updateCalls).toHaveLength(0);
  });
});

describe("incident API actor derivation", () => {
  it("derives the actor from the dispatcher session and strips client actor", async () => {
    const { repo, handlers } = fixtureWithIncident();
    const res = await handlers.update(
      incidentReq({
        user: DISPATCHER_USER,
        incidentId: INCIDENT_1,
        body: {
          version: 1,
          triageStatus: "DISPATCHED",
          priority: 1,
          assignedCrew: "  DPW-North-3  ",
          actor: "operator:forged",
        },
      }),
    );
    expect(res.status).toBe(200);
    const body = res.body as UpdateBody;
    expect(body.incident.version).toBe(2);
    expect(body.incident.triageStatus).toBe("DISPATCHED");
    expect(body.incident.priority).toBe(1);
    expect(body.incident.assignedCrew).toBe("DPW-North-3");
    expect("actor" in body.incident).toBe(false);

    expect(repo.updateCalls).toHaveLength(1);
    const call = repo.updateCalls[0];
    expect(call.actor).toBe("dispatcher@sfgov.org");
    expect(call.patch).toEqual({
      triageStatus: "DISPATCHED",
      priority: 1,
      assignedCrew: "DPW-North-3",
    });
    expect("actor" in call.patch).toBe(false);
    expect(repo.events).toHaveLength(1);
    expect(repo.events[0].actor).toBe("dispatcher@sfgov.org");
    expect(repo.events[0].patch).toEqual(call.patch);
  });

  it("derives the actor from the ADMIN session even with forged, null, or omitted actor", async () => {
    const bodies = [
      { version: 1, triageStatus: "TRIAGED", actor: "system:sync" },
      { version: 1, triageStatus: "TRIAGED", actor: null },
      { version: 1, triageStatus: "TRIAGED" },
    ];
    for (const body of bodies) {
      const { repo, handlers } = fixtureWithIncident();
      const res = await handlers.update(
        incidentReq({ user: ADMIN_USER, incidentId: INCIDENT_1, body }),
      );
      expect(res.status).toBe(200);
      expect(repo.updateCalls[0].actor).toBe("admin@sfgov.org");
      expect(repo.events[0].actor).toBe("admin@sfgov.org");
      expect(repo.events[0].actor).not.toBe("operator:web");
    }
  });

  it("ignores role, actorUserId, permission, and other unknown fields", async () => {
    const { repo, handlers } = fixtureWithIncident();
    const res = await handlers.update(
      incidentReq({
        user: DISPATCHER_USER,
        incidentId: INCIDENT_1,
        body: {
          version: 1,
          triageStatus: "TRIAGED",
          role: "ADMIN",
          actorUserId: "user-admin",
          permission: "admin:users:manage",
          actor: "system:sync",
          extra: "ignored",
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(Object.keys(repo.updateCalls[0].patch)).toEqual(["triageStatus"]);
    expect(repo.updateCalls[0].actor).toBe("dispatcher@sfgov.org");
  });
});

describe("incident API validation & optimistic locking", () => {
  it("preserves optimistic locking and records no event on conflict", async () => {
    const { repo, handlers } = fixtureWithIncident();
    const first = await handlers.update(
      incidentReq({
        user: DISPATCHER_USER,
        incidentId: INCIDENT_1,
        body: { version: 1, triageStatus: "DISPATCHED" },
      }),
    );
    expect(first.status).toBe(200);
    expect((first.body as UpdateBody).incident.version).toBe(2);

    const stale = await handlers.update(
      incidentReq({
        user: DISPATCHER_USER,
        incidentId: INCIDENT_1,
        body: { version: 1, triageStatus: "RESOLVED", priority: 1 },
      }),
    );
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({
      error: `Version conflict updating incident ${INCIDENT_1}`,
      code: "CONFLICT",
    });
    expectNoStoreHeaders(stale);
    expect(repo.events).toHaveLength(1);
    const current = repo.incidents.get(INCIDENT_1);
    expect(current?.version).toBe(2);
    expect(current?.triageStatus).toBe("DISPATCHED");
    expect(current?.priority).toBe(2);
  });

  it("returns 400 Invalid JSON body when body parsing failed", async () => {
    const { repo, handlers } = fixtureWithIncident();
    const res = await handlers.update(
      incidentReq({
        user: DISPATCHER_USER,
        incidentId: INCIDENT_1,
        bodyParseFailed: true,
      }),
    );
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "Invalid JSON body",
      code: "INVALID_INPUT",
    });
    expectNoStoreHeaders(res);
    expect(repo.updateCalls).toHaveLength(0);
  });

  it("rejects invalid bodies with exact error messages and no repo call", async () => {
    const badCases: Array<{ body: unknown; error: string }> = [
      { body: null, error: "Request body must be a JSON object" },
      { body: [], error: "Request body must be a JSON object" },
      { body: "str", error: "Request body must be a JSON object" },
      {
        body: { triageStatus: "TRIAGED" },
        error: "version (number) is required for optimistic locking",
      },
      {
        body: { version: "1" },
        error: "version (number) is required for optimistic locking",
      },
      {
        body: { version: 0 },
        error: "version (number) is required for optimistic locking",
      },
      {
        body: { version: 1.5 },
        error: "version (number) is required for optimistic locking",
      },
      {
        body: { version: 1, triageStatus: "BOGUS" },
        error: "triageStatus must be one of NEW, TRIAGED, DISPATCHED, RESOLVED",
      },
      {
        body: { version: 1, triageStatus: null },
        error: "triageStatus must be one of NEW, TRIAGED, DISPATCHED, RESOLVED",
      },
      {
        body: { version: 1, priority: 0 },
        error: "priority must be an integer between 1 and 4",
      },
      {
        body: { version: 1, priority: 5 },
        error: "priority must be an integer between 1 and 4",
      },
      {
        body: { version: 1, priority: "1" },
        error: "priority must be an integer between 1 and 4",
      },
      {
        body: { version: 1, priority: null },
        error: "priority must be an integer between 1 and 4",
      },
      {
        body: { version: 1, assignedCrew: 123 },
        error: "assignedCrew must be a string or null",
      },
      {
        body: { version: 1, assignedCrew: "a".repeat(121) },
        error: "assignedCrew must be 120 characters or fewer",
      },
      {
        body: { version: 1, syncConflict: "yes" },
        error: "syncConflict must be a boolean",
      },
    ];

    for (const { body, error } of badCases) {
      const { repo, handlers } = fixtureWithIncident();
      const res = await handlers.update(
        incidentReq({
          user: DISPATCHER_USER,
          incidentId: INCIDENT_1,
          body,
        }),
      );
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error, code: "INVALID_INPUT" });
      expect(repo.updateCalls).toHaveLength(0);
    }
  });

  it("accepts blank/null assignedCrew and version-only bodies", async () => {
    {
      const { repo, handlers } = fixtureWithIncident();
      const res = await handlers.update(
        incidentReq({
          user: DISPATCHER_USER,
          incidentId: INCIDENT_1,
          body: { version: 1, assignedCrew: "   " },
        }),
      );
      expect(res.status).toBe(200);
      expect((res.body as UpdateBody).incident.assignedCrew).toBeNull();
      expect(repo.updateCalls[0].patch).toEqual({ assignedCrew: null });
    }
    {
      const { repo, handlers } = fixtureWithIncident();
      const res = await handlers.update(
        incidentReq({
          user: DISPATCHER_USER,
          incidentId: INCIDENT_1,
          body: { version: 1, assignedCrew: null },
        }),
      );
      expect(res.status).toBe(200);
      expect((res.body as UpdateBody).incident.assignedCrew).toBeNull();
      expect(repo.updateCalls[0].patch).toEqual({ assignedCrew: null });
    }
    {
      const { repo, handlers } = fixtureWithIncident();
      const res = await handlers.update(
        incidentReq({
          user: DISPATCHER_USER,
          incidentId: INCIDENT_1,
          body: { version: 1 },
        }),
      );
      expect(res.status).toBe(200);
      expect((res.body as UpdateBody).incident.version).toBe(2);
      expect(repo.updateCalls[0].patch).toEqual({});
    }
  });

  it("returns 404 for malformed or missing ids after permission checks", async () => {
    const { repo, handlers } = fixtureWithIncident();
    for (const incidentId of ["not-a-uuid", undefined]) {
      const res = await handlers.update(
        incidentReq({
          user: DISPATCHER_USER,
          incidentId,
          body: { version: 1, triageStatus: "TRIAGED" },
        }),
      );
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "Not found", code: "NOT_FOUND" });
    }
    expect(repo.updateCalls).toHaveLength(0);

    const unauth = await handlers.update(
      incidentReq({
        user: null,
        incidentId: "not-a-uuid",
        body: { version: 1 },
      }),
    );
    expect(unauth.status).toBe(401);
    expect(unauth.body).toEqual({
      error: "Authentication required",
      code: "UNAUTHENTICATED",
    } as ErrorBody);
  });

  it("maps unexpected repository failures to 500 without leaking details", async () => {
    {
      const { repo, handlers } = createIncidentFixture();
      repo.listIncidentsInBbox = async () => {
        throw new Error("db exploded: secret detail");
      };
      const res = await handlers.list(incidentReq({ user: VIEWER_USER }));
      expect(res.status).toBe(500);
      expect(res.body).toEqual({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      });
      expect(JSON.stringify(res.body)).not.toContain("db exploded");
      expectNoStoreHeaders(res);
    }
    {
      const { repo, handlers } = fixtureWithIncident();
      repo.getIncidentDetail = async () => {
        throw new Error("db exploded: secret detail");
      };
      const res = await handlers.get(
        incidentReq({ user: VIEWER_USER, incidentId: INCIDENT_1 }),
      );
      expect(res.status).toBe(500);
      expect(res.body).toEqual({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      });
      expect(JSON.stringify(res.body)).not.toContain("db exploded");
      expectNoStoreHeaders(res);
    }
    {
      const { repo, handlers } = fixtureWithIncident();
      repo.updateIncident = async () => {
        throw new Error("db exploded: secret detail");
      };
      const res = await handlers.update(
        incidentReq({
          user: DISPATCHER_USER,
          incidentId: INCIDENT_1,
          body: { version: 1, triageStatus: "TRIAGED" },
        }),
      );
      expect(res.status).toBe(500);
      expect(res.body).toEqual({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      });
      expect(JSON.stringify(res.body)).not.toContain("db exploded");
      expectNoStoreHeaders(res);
    }
  });
});

describe("incident API list filters", () => {
  it("applies the default SF bbox and explicit bbox/status filters", async () => {
    {
      const { repo, handlers } = createIncidentFixture();
      repo.seedIncident({ id: INCIDENT_1, category: "Streetlight" });
      const res = await handlers.list(incidentReq({ user: VIEWER_USER }));
      expect(res.status).toBe(200);
      expect(repo.listCalls[0].bbox).toEqual([-122.52, 37.7, -122.35, 37.82]);
    }
    {
      const { repo, handlers } = createIncidentFixture();
      repo.seedIncident({ id: INCIDENT_1, category: "Streetlight" });
      repo.seedIncident({
        id: INCIDENT_2,
        category: "Pothole",
        triageStatus: "DISPATCHED",
      });
      const res = await handlers.list(
        incidentReq({
          user: VIEWER_USER,
          searchParams: new URLSearchParams({
            bbox: "-122.5,37.7,-122.4,37.8",
            status: "dispatched",
          }),
        }),
      );
      expect(res.status).toBe(200);
      expect(repo.listCalls[0].bbox).toEqual([-122.5, 37.7, -122.4, 37.8]);
      expect(repo.listCalls[0].filters?.status).toBe("DISPATCHED");
      const body = res.body as ListBody;
      expect(body.count).toBe(1);
      expect(body.incidents[0].id).toBe(INCIDENT_2);
    }
  });

  it("rejects invalid bbox and status filters without calling the repo", async () => {
    for (const bbox of [
      "1,2,3",
      "-122.5,NaN,-122.4,37.8",
      "-122.4,37.7,-122.5,37.8",
    ]) {
      const { repo, handlers } = createIncidentFixture();
      const res = await handlers.list(
        incidentReq({
          user: VIEWER_USER,
          searchParams: new URLSearchParams({ bbox }),
        }),
      );
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: "Invalid bbox. Use minLng,minLat,maxLng,maxLat",
        code: "INVALID_INPUT",
      });
      expect(repo.listCalls).toHaveLength(0);
    }
    {
      const { repo, handlers } = createIncidentFixture();
      const res = await handlers.list(
        incidentReq({
          user: VIEWER_USER,
          searchParams: new URLSearchParams({ status: "bogus" }),
        }),
      );
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: "Invalid status. Use NEW, TRIAGED, DISPATCHED, or RESOLVED",
        code: "INVALID_INPUT",
      });
      expect(repo.listCalls).toHaveLength(0);
    }
  });
});

describe("toAuthErrorResult", () => {
  it("maps AuthError to its status and envelope", () => {
    const unauth = toAuthErrorResult(new AuthError("UNAUTHENTICATED"));
    expect(unauth.status).toBe(401);
    expect(unauth.body).toEqual({
      error: "Authentication required",
      code: "UNAUTHENTICATED",
    });
    expectNoStoreHeaders(unauth);

    const forbidden = toAuthErrorResult(new AuthError("FORBIDDEN"));
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toEqual({
      error: "Insufficient permissions",
      code: "FORBIDDEN",
    });
    expectNoStoreHeaders(forbidden);

    const bad = toAuthErrorResult(new AuthError("INVALID_INPUT", "bad"));
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: "bad", code: "INVALID_INPUT" });
    expectNoStoreHeaders(bad);
  });

  it("maps unknown errors to a generic 500 without leaking details", () => {
    const res = toAuthErrorResult(new Error("secret"));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: "Internal server error",
      code: "INTERNAL_ERROR",
    });
    expect(JSON.stringify(res.body)).not.toContain("secret");
    expectNoStoreHeaders(res);
  });
});
