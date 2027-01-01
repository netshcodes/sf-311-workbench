import { describe, expect, it } from "vitest";
import {
  buildIncidentDetailView,
  buildIncidentListQuery,
  describeIncidentEvent,
  EMPTY_INCIDENT_FILTERS,
  hasActiveFilters,
  isIncidentId,
  isPriority,
  isSlaBreached,
  isTriageStatus,
  MAX_CREW_LENGTH,
  OptimisticLockError,
  parseIncidentBbox,
  parseIncidentListParams,
  parseIncidentUpdateBody,
  type IncidentDetail,
  type IncidentListFilters,
} from "../incidents";
import type { Incident, IncidentEvent, Priority, TriageStatus } from "../types";

const BBOX_ERROR = "Invalid bbox. Use minLng,minLat,maxLng,maxLat";

describe("incident guards", () => {
  it("validates triage statuses", () => {
    for (const status of ["NEW", "TRIAGED", "DISPATCHED", "RESOLVED"]) {
      expect(isTriageStatus(status)).toBe(true);
    }
    for (const bad of ["NEW ", "new", "", null, undefined, 1, {}]) {
      expect(isTriageStatus(bad)).toBe(false);
    }
  });

  it("validates priorities", () => {
    for (const priority of [1, 2, 3, 4]) {
      expect(isPriority(priority)).toBe(true);
    }
    for (const bad of [0, 5, "1", 1.5, null, undefined, NaN]) {
      expect(isPriority(bad)).toBe(false);
    }
  });

  it("validates incident UUIDs case-insensitively", () => {
    expect(isIncidentId("11111111-1111-4111-8111-111111111111")).toBe(true);
    expect(isIncidentId("AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE")).toBe(true);
    for (const bad of [
      "",
      "abc",
      "11111111-1111-4111-8111-11111111111", // one short
      "11111111-1111-4111-8111-1111111111111", // one long
      "gggggggg-1111-4111-8111-111111111111", // non-hex
      null,
      123,
    ]) {
      expect(isIncidentId(bad)).toBe(false);
    }
  });

  it("constructs OptimisticLockError with a deterministic message", () => {
    const err = new OptimisticLockError("abc");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("OptimisticLockError");
    expect(err.message).toBe("Version conflict updating incident abc");
  });
});

describe("parseIncidentListParams", () => {
  it("returns nulls for missing params", () => {
    expect(parseIncidentListParams({})).toEqual(EMPTY_INCIDENT_FILTERS);
    expect(parseIncidentListParams({})).toEqual({
      q: null,
      status: null,
      priority: null,
      crew: null,
    });
  });

  it("supports URLSearchParams input", () => {
    const params = new URLSearchParams(
      "q=market+st&status=dispatched&priority=1&crew=assigned",
    );
    expect(parseIncidentListParams(params)).toEqual({
      q: "market st",
      status: "DISPATCHED",
      priority: 1,
      crew: "assigned",
    });
  });

  it("uses the first element for array values", () => {
    expect(
      parseIncidentListParams({
        q: ["first", "second"],
        status: ["triaged", "resolved"],
        priority: ["3", "1"],
        crew: ["unassigned", "assigned"],
      }),
    ).toEqual({
      q: "first",
      status: "TRIAGED",
      priority: 3,
      crew: "unassigned",
    });
  });

  it("trims and truncates q, and treats blank q as null", () => {
    const long = "a".repeat(150);
    expect(parseIncidentListParams({ q: `  ${long}  ` }).q).toBe(
      "a".repeat(100),
    );
    expect(parseIncidentListParams({ q: "   " }).q).toBeNull();
    expect(parseIncidentListParams({ q: "" }).q).toBeNull();
  });

  it("normalizes or ignores status, priority, and crew values", () => {
    expect(parseIncidentListParams({ status: "dispatched" }).status).toBe(
      "DISPATCHED",
    );
    expect(parseIncidentListParams({ status: "bogus" }).status).toBeNull();
    expect(parseIncidentListParams({ status: " NEW " }).status).toBe("NEW");

    expect(parseIncidentListParams({ priority: "1" }).priority).toBe(1);
    expect(parseIncidentListParams({ priority: "4" }).priority).toBe(4);
    expect(parseIncidentListParams({ priority: "05" }).priority).toBeNull();
    expect(parseIncidentListParams({ priority: "5" }).priority).toBeNull();
    expect(parseIncidentListParams({ priority: "x" }).priority).toBeNull();

    expect(parseIncidentListParams({ crew: "Assigned" }).crew).toBe("assigned");
    expect(parseIncidentListParams({ crew: "unassigned" }).crew).toBe(
      "unassigned",
    );
    expect(parseIncidentListParams({ crew: "other" }).crew).toBeNull();
  });
});

describe("buildIncidentListQuery & hasActiveFilters", () => {
  it("returns an empty string for empty filters", () => {
    expect(buildIncidentListQuery(EMPTY_INCIDENT_FILTERS)).toBe("");
  });

  it("builds params in canonical order", () => {
    const filters: IncidentListFilters = {
      q: "market st",
      status: "DISPATCHED",
      priority: 1,
      crew: "assigned",
    };
    expect(buildIncidentListQuery(filters)).toBe(
      "?q=market+st&status=DISPATCHED&priority=1&crew=assigned",
    );
  });

  it("round-trips with parseIncidentListParams", () => {
    const filters: IncidentListFilters = {
      q: "Market",
      status: "NEW",
      priority: 2,
      crew: "unassigned",
    };
    const query = buildIncidentListQuery(filters);
    expect(parseIncidentListParams(new URLSearchParams(query))).toEqual(
      filters,
    );
  });

  it("detects active filters", () => {
    expect(hasActiveFilters(EMPTY_INCIDENT_FILTERS)).toBe(false);
    expect(hasActiveFilters({ ...EMPTY_INCIDENT_FILTERS, q: "x" })).toBe(true);
    expect(hasActiveFilters({ ...EMPTY_INCIDENT_FILTERS, status: "NEW" })).toBe(
      true,
    );
    expect(hasActiveFilters({ ...EMPTY_INCIDENT_FILTERS, priority: 1 })).toBe(
      true,
    );
    expect(
      hasActiveFilters({ ...EMPTY_INCIDENT_FILTERS, crew: "assigned" }),
    ).toBe(true);
  });
});

describe("parseIncidentBbox", () => {
  it("defaults to the SF bbox when missing", () => {
    expect(parseIncidentBbox(null)).toEqual({
      ok: true,
      bbox: [-122.52, 37.7, -122.35, 37.82],
    });
    expect(parseIncidentBbox(undefined)).toEqual({
      ok: true,
      bbox: [-122.52, 37.7, -122.35, 37.82],
    });
  });

  it("accepts a valid explicit bbox", () => {
    expect(parseIncidentBbox("-122.5,37.7,-122.4,37.8")).toEqual({
      ok: true,
      bbox: [-122.5, 37.7, -122.4, 37.8],
    });
    expect(parseIncidentBbox(" -122.5 , 37.7 , -122.4 , 37.8 ")).toEqual({
      ok: true,
      bbox: [-122.5, 37.7, -122.4, 37.8],
    });
  });

  it("rejects malformed bboxes with the exact error", () => {
    for (const bad of [
      "",
      "   ",
      "1,2,3",
      "a,b,c,d",
      "10,37,-10,38",
      "-122.5,37.8,-122.4,37.7",
      "-122.5,37.8,-122.4,37.8",
      "NaN,37,-122,38",
    ]) {
      expect(parseIncidentBbox(bad)).toEqual({ ok: false, error: BBOX_ERROR });
    }
  });
});

describe("parseIncidentUpdateBody", () => {
  it("rejects non-object bodies", () => {
    for (const body of [null, [], "str", 42, true, undefined]) {
      expect(parseIncidentUpdateBody(body)).toEqual({
        ok: false,
        error: "Request body must be a JSON object",
      });
    }
  });

  it("requires an integer version >= 1", () => {
    for (const body of [
      {},
      { version: "1" },
      { version: 0 },
      { version: -1 },
      { version: 1.5 },
      { version: null },
      { triageStatus: "TRIAGED" },
    ]) {
      expect(parseIncidentUpdateBody(body)).toEqual({
        ok: false,
        error: "version (number) is required for optimistic locking",
      });
    }
  });

  it("accepts a full valid body and never includes actor", () => {
    const result = parseIncidentUpdateBody({
      version: 2,
      triageStatus: "DISPATCHED",
      priority: 1,
      assignedCrew: "  Crew A  ",
      syncConflict: true,
    });
    expect(result).toEqual({
      ok: true,
      value: {
        version: 2,
        patch: {
          triageStatus: "DISPATCHED",
          priority: 1,
          assignedCrew: "Crew A",
          syncConflict: true,
        },
      },
    });
    if (result.ok) {
      expect("actor" in result.value.patch).toBe(false);
    }
  });

  it("ignores unknown fields and actor/actorEmail", () => {
    const result = parseIncidentUpdateBody({
      version: 2,
      triageStatus: "RESOLVED",
      actor: "forged",
      actorEmail: "x@example.com",
      role: "ADMIN",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(Object.keys(result.value.patch)).toEqual(["triageStatus"]);
      expect(result.value.patch).toEqual({ triageStatus: "RESOLVED" });
    }
  });

  it("returns an empty patch when only version is supplied", () => {
    expect(parseIncidentUpdateBody({ version: 1 })).toEqual({
      ok: true,
      value: { version: 1, patch: {} },
    });
  });

  it("validates triageStatus strictly", () => {
    for (const bad of ["BOGUS", "new", null, 1]) {
      expect(
        parseIncidentUpdateBody({ version: 1, triageStatus: bad }),
      ).toEqual({
        ok: false,
        error: "triageStatus must be one of NEW, TRIAGED, DISPATCHED, RESOLVED",
      });
    }
  });

  it("validates priority strictly", () => {
    for (const bad of [0, 5, "1", null, 2.5]) {
      expect(parseIncidentUpdateBody({ version: 1, priority: bad })).toEqual({
        ok: false,
        error: "priority must be an integer between 1 and 4",
      });
    }
  });

  it("normalizes assignedCrew values and enforces length", () => {
    const blank = parseIncidentUpdateBody({ version: 1, assignedCrew: "  " });
    expect(blank).toEqual({
      ok: true,
      value: { version: 1, patch: { assignedCrew: null } },
    });

    const explicitNull = parseIncidentUpdateBody({
      version: 1,
      assignedCrew: null,
    });
    expect(explicitNull).toEqual({
      ok: true,
      value: { version: 1, patch: { assignedCrew: null } },
    });

    const trimmed = parseIncidentUpdateBody({
      version: 1,
      assignedCrew: "  Crew A  ",
    });
    expect(trimmed).toEqual({
      ok: true,
      value: { version: 1, patch: { assignedCrew: "Crew A" } },
    });

    expect(
      parseIncidentUpdateBody({
        version: 1,
        assignedCrew: "a".repeat(MAX_CREW_LENGTH + 1),
      }),
    ).toEqual({
      ok: false,
      error: "assignedCrew must be 120 characters or fewer",
    });

    // 120 code points of astral emoji (240 UTF-16 units) is within the limit.
    expect(
      parseIncidentUpdateBody({
        version: 1,
        assignedCrew: "😀".repeat(MAX_CREW_LENGTH),
      }).ok,
    ).toBe(true);

    expect(parseIncidentUpdateBody({ version: 1, assignedCrew: 123 })).toEqual({
      ok: false,
      error: "assignedCrew must be a string or null",
    });
  });

  it("validates syncConflict as a boolean", () => {
    expect(
      parseIncidentUpdateBody({ version: 1, syncConflict: false }),
    ).toEqual({
      ok: true,
      value: { version: 1, patch: { syncConflict: false } },
    });
    expect(
      parseIncidentUpdateBody({ version: 1, syncConflict: "yes" }),
    ).toEqual({ ok: false, error: "syncConflict must be a boolean" });
  });
});

describe("isSlaBreached", () => {
  const now = new Date("2026-01-10T12:00:00.000Z");
  const before = new Date(now.getTime() - 60_000);
  const after = new Date(now.getTime() + 60_000);

  it("flags overdue open incidents", () => {
    for (const status of ["NEW", "TRIAGED", "DISPATCHED"] as TriageStatus[]) {
      expect(
        isSlaBreached({ slaDueAt: before, triageStatus: status }, now),
      ).toBe(true);
    }
  });

  it("never flags RESOLVED incidents", () => {
    expect(
      isSlaBreached({ slaDueAt: before, triageStatus: "RESOLVED" }, now),
    ).toBe(false);
  });

  it("does not flag future or exactly-due incidents", () => {
    expect(isSlaBreached({ slaDueAt: after, triageStatus: "NEW" }, now)).toBe(
      false,
    );
    expect(isSlaBreached({ slaDueAt: now, triageStatus: "NEW" }, now)).toBe(
      false,
    );
  });
});

describe("describeIncidentEvent", () => {
  it("describes CREATED", () => {
    expect(
      describeIncidentEvent({
        eventType: "CREATED",
        payload: { serviceRequestId: "SR-1" },
      }),
    ).toBe("Incident created from case SR-1");
    expect(describeIncidentEvent({ eventType: "CREATED", payload: {} })).toBe(
      "Incident created",
    );
  });

  it("describes CASE_LINKED", () => {
    expect(
      describeIncidentEvent({
        eventType: "CASE_LINKED",
        payload: { serviceRequestId: "SR-2" },
      }),
    ).toBe("Case SR-2 linked");
    expect(
      describeIncidentEvent({ eventType: "CASE_LINKED", payload: {} }),
    ).toBe("Case linked");
  });

  it("describes STATUS_CHANGE in canonical order", () => {
    expect(
      describeIncidentEvent({
        eventType: "STATUS_CHANGE",
        payload: {
          syncConflict: true,
          assignedCrew: "DPW-North-3",
          priority: 1,
          triageStatus: "DISPATCHED",
        },
      }),
    ).toBe(
      "Status: DISPATCHED · Priority: P1 · Crew: DPW-North-3 · Sync conflict flagged",
    );
    expect(
      describeIncidentEvent({
        eventType: "STATUS_CHANGE",
        payload: { triageStatus: "RESOLVED" },
      }),
    ).toBe("Status: RESOLVED");
    expect(
      describeIncidentEvent({ eventType: "STATUS_CHANGE", payload: {} }),
    ).toBe("No field changes");
    expect(
      describeIncidentEvent({
        eventType: "STATUS_CHANGE",
        payload: { assignedCrew: null },
      }),
    ).toBe("Crew: Unassigned");
    expect(
      describeIncidentEvent({
        eventType: "STATUS_CHANGE",
        payload: { assignedCrew: "", syncConflict: false },
      }),
    ).toBe("Crew: Unassigned · Sync conflict cleared");
  });

  it("describes SYNC_CONFLICT with or without a reason", () => {
    expect(
      describeIncidentEvent({
        eventType: "SYNC_CONFLICT",
        payload: { reason: "All linked 311 cases closed by city" },
      }),
    ).toBe("Sync conflict: All linked 311 cases closed by city");
    expect(
      describeIncidentEvent({ eventType: "SYNC_CONFLICT", payload: {} }),
    ).toBe("Sync conflict flagged");
    expect(
      describeIncidentEvent({
        eventType: "SYNC_CONFLICT",
        payload: { reason: "" },
      }),
    ).toBe("Sync conflict flagged");
  });

  it("describes MERGE, SPLIT, and passes unknown types through", () => {
    expect(describeIncidentEvent({ eventType: "MERGE", payload: {} })).toBe(
      "Cases merged",
    );
    expect(describeIncidentEvent({ eventType: "SPLIT", payload: {} })).toBe(
      "Incident split",
    );
    expect(
      describeIncidentEvent({
        eventType: "CUSTOM_EVENT" as unknown as IncidentEvent["eventType"],
        payload: {},
      }),
    ).toBe("CUSTOM_EVENT");
  });
});

describe("buildIncidentDetailView", () => {
  const now = new Date("2026-01-10T12:00:00.000Z");

  function makeIncident(overrides: Partial<Incident> = {}): Incident {
    return {
      id: "11111111-1111-4111-8111-111111111111",
      category: "Streetlight",
      lng: -122.4194,
      lat: 37.7749,
      triageStatus: "DISPATCHED",
      priority: 1 as Priority,
      assignedCrew: "DPW-North-3",
      slaDueAt: new Date(now.getTime() - 60_000),
      syncConflict: false,
      conflictReason: null,
      version: 3,
      createdAt: new Date("2026-01-09T00:00:00.000Z"),
      updatedAt: new Date("2026-01-09T06:00:00.000Z"),
      ...overrides,
    };
  }

  function makeDetail(incident: Incident): IncidentDetail {
    return {
      incident,
      cases: [
        {
          serviceRequestId: "SR-100",
          requestedAt: new Date("2026-01-09T00:00:00.000Z"),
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
          incidentId: incident.id,
          actor: "system:cluster",
          eventType: "CREATED",
          payload: { serviceRequestId: "SR-100" },
          createdAt: new Date("2026-01-09T00:00:00.000Z"),
        },
        {
          id: 2,
          incidentId: incident.id,
          actor: "dispatcher@sfgov.org",
          eventType: "STATUS_CHANGE",
          payload: { triageStatus: "DISPATCHED" },
          createdAt: new Date("2026-01-09T06:00:00.000Z"),
        },
      ],
    };
  }

  it("returns null for a missing detail", () => {
    expect(buildIncidentDetailView(null, now)).toBeNull();
  });

  it("shapes the detail view without mutating its input", () => {
    const incident = makeIncident();
    const detail = makeDetail(incident);
    const view = buildIncidentDetailView(detail, now);
    expect(view).not.toBeNull();
    if (!view) return;

    expect(view.incident).toBe(detail.incident);
    expect(view.cases).toBe(detail.cases);
    expect(view.cases[0]).toBe(detail.cases[0]);
    expect(view.slaBreached).toBe(true);
    expect(view.events).toHaveLength(2);
    expect(view.events[0].summary).toBe("Incident created from case SR-100");
    expect(view.events[1].summary).toBe("Status: DISPATCHED");
    expect(view.events[0].id).toBe(1);

    // Input events are not mutated with a summary field.
    expect("summary" in detail.events[0]).toBe(false);
    expect("summary" in detail.events[1]).toBe(false);
  });

  it("computes SLA breach from the injected clock and RESOLVED state", () => {
    const resolved = makeIncident({ triageStatus: "RESOLVED" });
    const view = buildIncidentDetailView(makeDetail(resolved), now);
    expect(view?.slaBreached).toBe(false);

    const future = makeIncident({
      slaDueAt: new Date(now.getTime() + 60_000),
    });
    const futureView = buildIncidentDetailView(makeDetail(future), now);
    expect(futureView?.slaBreached).toBe(false);
  });
});
