import {
  getSlaHoursForCategory,
  type Incident,
  type Priority,
  type TriageStatus,
} from "../../domain/types";

type Example = [
  string,
  string,
  number,
  number,
  TriageStatus,
  Priority,
  string | null,
  number,
  number,
];
const examples: Example[] = [
  [
    "Streetlight outage",
    "Market St & 9th St",
    -122.4168,
    37.7766,
    "NEW",
    1,
    null,
    3,
    74,
  ],
  [
    "Sewer backup",
    "Hayes St & Gough St",
    -122.423,
    37.7769,
    "DISPATCHED",
    1,
    "Water 04",
    2,
    4,
  ],
  [
    "Street cleaning",
    "Valencia St & 16th St",
    -122.4216,
    37.765,
    "TRIAGED",
    2,
    "Mission 02",
    2,
    5,
  ],
  [
    "Damaged sidewalk",
    "Folsom St & 8th St",
    -122.4091,
    37.7746,
    "NEW",
    2,
    null,
    1,
    8,
  ],
  [
    "Fallen tree",
    "Duboce Park",
    -122.4338,
    37.7697,
    "DISPATCHED",
    2,
    "Parks 06",
    3,
    7,
  ],
  ["Graffiti", "Civic Center Plaza", -122.4188, 37.7796, "NEW", 3, null, 2, 3],
  [
    "Blocked street",
    "Franklin St & Fell St",
    -122.421,
    37.7758,
    "TRIAGED",
    2,
    null,
    1,
    2,
  ],
  [
    "Street cleaning",
    "Mission Dolores Park",
    -122.4269,
    37.7596,
    "RESOLVED",
    4,
    "Mission 01",
    1,
    9,
  ],
  [
    "Parking obstruction",
    "Polk St & Bush St",
    -122.4201,
    37.7883,
    "NEW",
    3,
    null,
    1,
    1,
  ],
  [
    "Muni stop damage",
    "Church St & Market St",
    -122.4288,
    37.7675,
    "RESOLVED",
    3,
    "Transit 08",
    2,
    21,
  ],
];

type Edit = Pick<
  Incident,
  "version" | "triageStatus" | "priority" | "assignedCrew"
> & { syncConflict?: false };
function sample(
  [
    category,
    address,
    lng,
    lat,
    triageStatus,
    priority,
    assignedCrew,
    count,
    hours,
  ]: Example,
  index: number,
  now: number,
) {
  const createdAt = new Date(now - hours * 3600000);
  const syncConflict = index === 1;
  const incident: Incident = {
    id: "demo-" + index,
    category,
    lng,
    lat,
    triageStatus,
    priority,
    assignedCrew,
    createdAt,
    updatedAt: createdAt,
    version: 1,
    syncConflict,
    conflictReason: syncConflict
      ? "The city closed both reports while a crew was still assigned."
      : null,
    slaDueAt: new Date(
      createdAt.getTime() + getSlaHoursForCategory(category) * 3600000,
    ),
  };
  const cases = Array.from({ length: count }, (_, i) => ({
    serviceRequestId: String(311000 + index * 10 + i),
    requestedAt: new Date(createdAt.getTime() + i * 300000).toISOString(),
    cityStatus: syncConflict || triageStatus === "RESOLVED" ? "Closed" : "Open",
    address,
    subtype: null,
  }));
  const events = cases
    .map((c, i) => ({
      id: i + 1,
      actor: "Demo worker",
      eventType: i ? "CASE_LINKED" : "CREATED",
      createdAt: c.requestedAt,
      payload: {} as Record<string, unknown>,
    }))
    .reverse();
  return { incident, cases, events };
}

// Each mounted demo owns its data. No shared account, storage or API credentials.
export function createDemoSession(now = Date.now()) {
  const records = examples.map((row, index) => sample(row, index, now));
  function read(id: string) {
    const record = records.find((r) => r.incident.id === id);
    if (!record) throw new Error("Unknown demo incident");
    return record;
  }
  return {
    list(
      status: TriageStatus | "ALL",
      bounds?: { contains(point: [number, number]): boolean },
    ) {
      return records
        .filter(
          ({ incident: i }) =>
            (status === "ALL" || status === i.triageStatus) &&
            (!bounds || bounds.contains([i.lng, i.lat])),
        )
        .map(({ incident, cases }) => ({
          ...incident,
          caseCount: cases.length,
        }));
    },
    detail(id: string) {
      return structuredClone(read(id));
    },
    update(id: string, edit: Edit) {
      const record = read(id);
      if (edit.version !== record.incident.version) return false;
      const updatedAt = new Date();
      record.incident = {
        ...record.incident,
        ...edit,
        updatedAt,
        version: edit.version + 1,
        conflictReason:
          edit.syncConflict === false ? null : record.incident.conflictReason,
      };
      record.events.unshift({
        id: record.events.length + 1,
        actor: "You",
        eventType: "STATUS_CHANGE",
        createdAt: updatedAt.toISOString(),
        payload: { ...edit },
      });
      return true;
    },
  };
}
export type DemoSession = ReturnType<typeof createDemoSession>;
