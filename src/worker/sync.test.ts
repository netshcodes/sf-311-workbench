import { afterEach, describe, expect, it, vi } from "vitest";
import { runSync } from "./sync";
import { updateWatermark, upsertRawCases } from "../db/rawCases";

vi.mock("../db/rawCases", () => ({
  getWatermark: async () => new Date("2026-12-01T00:00:00Z"),
  upsertRawCases: vi.fn(async (rows: { serviceRequestId: string }[]) =>
    rows.map((row) => row.serviceRequestId),
  ),
  updateWatermark: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DataSF ingestion", () => {
  it("pages through timestamp ties and only checkpoints committed batches", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const page = Array.from({ length: 1000 }, (_, index) => ({
      service_request_id: String(index + 1000),
      requested_datetime: "2026-12-15T10:00:00.000",
      updated_datetime: "2026-12-15T10:30:00.000",
    }));
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(
        Response.json([{ ...page[0], service_request_id: "2000" }]),
      );
    vi.stubGlobal("fetch", fetchPage);
    await expect(runSync(async () => {})).resolves.toMatchObject({
      totalUpserted: 1001,
    });
    const nextQuery = JSON.parse(fetchPage.mock.calls[1][1].body).query;
    expect(nextQuery).toContain("service_request_id::text > '1999'");
    expect(nextQuery).toContain("2026-12-15T10:30:00.000");
    expect(updateWatermark).toHaveBeenCalledTimes(2);
    expect(upsertRawCases).toHaveBeenCalledBefore(vi.mocked(updateWatermark));
  });
  it("leaves the watermark unchanged when a batch fails", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json([
        {
          service_request_id: "123",
          requested_datetime: "2026-12-10",
          updated_datetime: "2026-12-15",
        },
      ]),
    );
    vi.mocked(upsertRawCases).mockRejectedValueOnce(new Error("write failed"));
    await expect(runSync(async () => {})).rejects.toThrow("write failed");
    expect(updateWatermark).not.toHaveBeenCalled();
  });
  it("accepts a successful empty sync without inventing a new cursor", async () => {
    vi.stubGlobal("fetch", async () => Response.json([]));
    await expect(runSync(async () => {})).resolves.toMatchObject({
      totalUpserted: 0,
    });
    expect(updateWatermark).not.toHaveBeenCalled();
  });
});
