import { describe, expect, it } from "vitest";
import { createDemoSession } from "./session";
describe("Recruiter demo", () => {
  it("keeps edits and audit history local to a single demo", () => {
    const a = createDemoSession(),
      b = createDemoSession();
    const edit = {
      version: 1,
      assignedCrew: "Team 1",
      priority: 2,
      triageStatus: "DISPATCHED",
    } as const;
    expect(a.update("demo-0", edit)).toBe(true);
    expect(a.update("demo-0", edit)).toBe(false);
    expect(a.detail("demo-0").events[0].actor).toBe("You");
    expect(a.list("DISPATCHED").some((i) => i.assignedCrew === "Team 1")).toBe(
      true,
    );
    expect(b.detail("demo-0").incident.assignedCrew).toBeNull();
    expect(b.detail("demo-0").cases).toHaveLength(3);
  });
  it("filters to the viewport and supports conflict review", () => {
    const demo = createDemoSession();
    expect(demo.list("ALL", { contains: () => false })).toHaveLength(0);
    const conflict = demo.list("ALL").find((i) => i.syncConflict)!;
    demo.update(conflict.id, {
      version: conflict.version,
      assignedCrew: null,
      triageStatus: "RESOLVED",
      priority: 2,
      syncConflict: false,
    });
    expect(demo.detail(conflict.id).incident.conflictReason).toBeNull();
  });
});
