import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "../client";
import { upsertRawCases } from "../rawCases";
import {
  assignCaseToIncident,
  OptimisticLockError,
  updateIncident,
} from "../incidents";
import type { Raw311Case } from "../../domain/types";

const TEST_PREFIX = "TEST_CASE_";

function makeCase(
  overrides: Partial<Raw311Case> & { serviceRequestId: string },
): Raw311Case {
  const now = new Date();
  return {
    requestedAt: now,
    updatedAt: now,
    closedAt: null,
    cityStatus: "Open",
    category: "Test Clustering Category",
    subtype: null,
    agency: "DPW",
    address: "100 Market St",
    district: 6,
    lng: -122.4194,
    lat: 37.7749,
    rawPayload: {},
    ...overrides,
  };
}

beforeEach(async () => {
  await pool.query(
    `DELETE FROM incidents WHERE category = 'Test Clustering Category'`,
  );
  await pool.query(
    `DELETE FROM raw_311_cases WHERE service_request_id LIKE '${TEST_PREFIX}%'`,
  );
});

afterAll(async () => {
  await pool.query(
    `DELETE FROM incidents WHERE category = 'Test Clustering Category'`,
  );
  await pool.query(
    `DELETE FROM raw_311_cases WHERE service_request_id LIKE '${TEST_PREFIX}%'`,
  );
  await pool.end();
});

describe("Spatial-temporal clustering & conflict handling", () => {
  it("merges two cases ~30m apart into a single incident", async () => {
    await upsertRawCases([
      makeCase({
        serviceRequestId: `${TEST_PREFIX}1`,
        lng: -122.4194,
        lat: 37.7749,
      }),
      makeCase({
        serviceRequestId: `${TEST_PREFIX}2`,
        lng: -122.4191,
        lat: 37.7749,
      }), // ~26m east
    ]);

    const r1 = await assignCaseToIncident(`${TEST_PREFIX}1`);
    const r2 = await assignCaseToIncident(`${TEST_PREFIX}2`);

    expect(r1?.created).toBe(true);
    expect(r2?.created).toBe(false);
    expect(r2?.incidentId).toBe(r1?.incidentId);
  });

  it("creates separate incidents for cases ~500m apart", async () => {
    await upsertRawCases([
      makeCase({
        serviceRequestId: `${TEST_PREFIX}3`,
        lng: -122.4194,
        lat: 37.7749,
      }),
      makeCase({
        serviceRequestId: `${TEST_PREFIX}4`,
        lng: -122.4137,
        lat: 37.7749,
      }), // ~500m east
    ]);

    const r1 = await assignCaseToIncident(`${TEST_PREFIX}3`);
    const r2 = await assignCaseToIncident(`${TEST_PREFIX}4`);

    expect(r1?.created).toBe(true);
    expect(r2?.created).toBe(true);
    expect(r2?.incidentId).not.toBe(r1?.incidentId);
  });

  it("flags sync_conflict when city closes all cases while incident is DISPATCHED", async () => {
    await upsertRawCases([makeCase({ serviceRequestId: `${TEST_PREFIX}5` })]);
    const r1 = await assignCaseToIncident(`${TEST_PREFIX}5`);

    // Operator dispatches crew
    const updated = await updateIncident(
      r1!.incidentId,
      1,
      { triageStatus: "DISPATCHED", assignedCrew: "Crew-Alpha" },
      "operator:nitish",
    );
    expect(updated.version).toBe(2);

    // City closes the 311 ticket on next sync
    await upsertRawCases([
      makeCase({ serviceRequestId: `${TEST_PREFIX}5`, cityStatus: "Closed" }),
    ]);
    const r2 = await assignCaseToIncident(`${TEST_PREFIX}5`);

    expect(r2?.conflictFlagged).toBe(true);
  });

  it("rejects stale version updates with OptimisticLockError", async () => {
    await upsertRawCases([makeCase({ serviceRequestId: `${TEST_PREFIX}6` })]);
    const r1 = await assignCaseToIncident(`${TEST_PREFIX}6`);

    await updateIncident(
      r1!.incidentId,
      1,
      { triageStatus: "TRIAGED" },
      "operator:a",
    );

    await expect(
      updateIncident(
        r1!.incidentId,
        1,
        { triageStatus: "DISPATCHED" },
        "operator:b",
      ),
    ).rejects.toThrow(OptimisticLockError);
  });
});
