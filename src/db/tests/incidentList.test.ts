import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  EMPTY_INCIDENT_FILTERS,
  type IncidentListFilters,
} from "../../domain/incidents";
import type { Raw311Case } from "../../domain/types";
import { pool } from "../client";
import {
  assignCaseToIncident,
  getIncidentDetail,
  listIncidents,
  updateIncident,
} from "../incidents";
import { upsertRawCases } from "../rawCases";

const CATEGORY = "Test List Category";
const PREFIX = "TEST_LIST_";

// Seed at an old timestamp so the test incident sorts before dev/synced data
// under `ORDER BY sync_conflict DESC, sla_due_at ASC` and stays within the
// listIncidents limit even on a shared database.
const SEED_REQUESTED_AT = new Date("2020-01-01T00:00:00.000Z");

function makeCase(
  overrides: Partial<Raw311Case> & { serviceRequestId: string },
): Raw311Case {
  const now = new Date();
  return {
    requestedAt: SEED_REQUESTED_AT,
    updatedAt: now,
    closedAt: null,
    cityStatus: "Open",
    category: CATEGORY,
    subtype: null,
    agency: "DPW",
    address: "742 List Test Ave",
    district: 6,
    lng: -122.4194,
    lat: 37.7749,
    rawPayload: {},
    ...overrides,
  };
}

async function cleanup(): Promise<void> {
  await pool.query(`DELETE FROM incidents WHERE category = $1`, [CATEGORY]);
  await pool.query(
    `DELETE FROM raw_311_cases WHERE service_request_id LIKE $1`,
    [`${PREFIX}%`],
  );
}

async function seedIncident(
  serviceRequestId: string,
  overrides: Partial<Raw311Case> = {},
): Promise<string> {
  await upsertRawCases([makeCase({ serviceRequestId, ...overrides })]);
  const result = await assignCaseToIncident(serviceRequestId);
  if (!result)
    throw new Error(`Failed to seed incident for ${serviceRequestId}`);
  return result.incidentId;
}

beforeEach(cleanup);

afterAll(async () => {
  await cleanup();
  await pool.end();
});

describe("listIncidents (DB)", () => {
  it("returns the seeded incident with caseCount and primaryAddress", async () => {
    const incidentId = await seedIncident(`${PREFIX}1`, {
      address: "100 List Test St",
    });

    const rows = await listIncidents(EMPTY_INCIDENT_FILTERS);
    const row = rows.find((r) => r.id === incidentId);
    expect(row).toBeDefined();
    expect(row?.caseCount).toBe(1);
    expect(row?.primaryAddress).toBe("100 List Test St");
    expect(row?.category).toBe(CATEGORY);
    expect(row?.triageStatus).toBe("NEW");
    expect(row?.priority).toBe(2);
  });

  it("matches q by category, incident id substring, case id, and address", async () => {
    const incidentId = await seedIncident(`${PREFIX}Q1`, {
      address: "888 List Query Way",
    });

    const withQ = (q: string): IncidentListFilters => ({
      ...EMPTY_INCIDENT_FILTERS,
      q,
    });

    const byCategory = await listIncidents(withQ(CATEGORY));
    expect(byCategory.some((r) => r.id === incidentId)).toBe(true);

    const byId = await listIncidents(withQ(incidentId.slice(0, 8)));
    expect(byId.some((r) => r.id === incidentId)).toBe(true);

    const byCaseId = await listIncidents(withQ(`${PREFIX}q1`));
    expect(byCaseId.some((r) => r.id === incidentId)).toBe(true);

    const byAddress = await listIncidents(withQ("888 list query way"));
    expect(byAddress.some((r) => r.id === incidentId)).toBe(true);

    const noMatch = await listIncidents(withQ("zzz-no-such-incident-xyz"));
    expect(noMatch.some((r) => r.id === incidentId)).toBe(false);
  });

  it("filters by status before and after an update", async () => {
    const incidentId = await seedIncident(`${PREFIX}2`);

    const newRows = await listIncidents({
      ...EMPTY_INCIDENT_FILTERS,
      status: "NEW",
    });
    expect(newRows.some((r) => r.id === incidentId)).toBe(true);

    const dispatchedBefore = await listIncidents({
      ...EMPTY_INCIDENT_FILTERS,
      status: "DISPATCHED",
    });
    expect(dispatchedBefore.some((r) => r.id === incidentId)).toBe(false);

    await updateIncident(
      incidentId,
      1,
      { triageStatus: "DISPATCHED" },
      "test-actor@sfgov.org",
    );

    const newAfter = await listIncidents({
      ...EMPTY_INCIDENT_FILTERS,
      status: "NEW",
    });
    expect(newAfter.some((r) => r.id === incidentId)).toBe(false);

    const dispatchedAfter = await listIncidents({
      ...EMPTY_INCIDENT_FILTERS,
      status: "DISPATCHED",
    });
    expect(dispatchedAfter.some((r) => r.id === incidentId)).toBe(true);
  });

  it("filters by priority before and after an update", async () => {
    const incidentId = await seedIncident(`${PREFIX}3`);

    const p2 = await listIncidents({
      ...EMPTY_INCIDENT_FILTERS,
      priority: 2,
    });
    expect(p2.some((r) => r.id === incidentId)).toBe(true);

    const p1Before = await listIncidents({
      ...EMPTY_INCIDENT_FILTERS,
      priority: 1,
    });
    expect(p1Before.some((r) => r.id === incidentId)).toBe(false);

    await updateIncident(
      incidentId,
      1,
      { priority: 1 },
      "test-actor@sfgov.org",
    );

    const p1After = await listIncidents({
      ...EMPTY_INCIDENT_FILTERS,
      priority: 1,
    });
    expect(p1After.some((r) => r.id === incidentId)).toBe(true);

    const p2After = await listIncidents({
      ...EMPTY_INCIDENT_FILTERS,
      priority: 2,
    });
    expect(p2After.some((r) => r.id === incidentId)).toBe(false);
  });

  it("filters by crew assigned/unassigned before and after an update", async () => {
    const incidentId = await seedIncident(`${PREFIX}4`);

    const unassignedBefore = await listIncidents({
      ...EMPTY_INCIDENT_FILTERS,
      crew: "unassigned",
    });
    expect(unassignedBefore.some((r) => r.id === incidentId)).toBe(true);

    const assignedBefore = await listIncidents({
      ...EMPTY_INCIDENT_FILTERS,
      crew: "assigned",
    });
    expect(assignedBefore.some((r) => r.id === incidentId)).toBe(false);

    await updateIncident(
      incidentId,
      1,
      { assignedCrew: "Crew-List" },
      "test-actor@sfgov.org",
    );

    const assignedAfter = await listIncidents({
      ...EMPTY_INCIDENT_FILTERS,
      crew: "assigned",
    });
    expect(assignedAfter.some((r) => r.id === incidentId)).toBe(true);

    const unassignedAfter = await listIncidents({
      ...EMPTY_INCIDENT_FILTERS,
      crew: "unassigned",
    });
    expect(unassignedAfter.some((r) => r.id === incidentId)).toBe(false);
  });
});

describe("getIncidentDetail (DB)", () => {
  it("returns null for invalid UUIDs without throwing", async () => {
    await expect(getIncidentDetail("not-a-uuid")).resolves.toBeNull();
  });

  it("returns typed detail with numeric event ids", async () => {
    const incidentId = await seedIncident(`${PREFIX}D1`);

    const detail = await getIncidentDetail(incidentId);
    expect(detail).not.toBeNull();
    if (!detail) return;

    expect(detail.incident.id).toBe(incidentId);
    expect(detail.cases).toHaveLength(1);
    expect(detail.cases[0].serviceRequestId).toBe(`${PREFIX}D1`);
    expect(detail.cases[0].assignmentSource).toBe("AUTO");
    expect(detail.cases[0].requestedAt).toBeInstanceOf(Date);
    expect(detail.events.length).toBeGreaterThan(0);
    expect(typeof detail.events[0].id).toBe("number");
    expect(detail.events[0].eventType).toBe("CREATED");
  });
});
