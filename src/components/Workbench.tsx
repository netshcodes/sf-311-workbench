"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { DemoSession } from "@/app/demo/session";
import WorkerStatus from "./WorkerStatus";
import Link from "next/link";
import * as maplibregl from "maplibre-gl";
import { incidentDetailPath } from "@/auth/routes";
import { PRIORITY_LABELS } from "@/domain/incidents";
import type { Incident, Priority, TriageStatus } from "@/domain/types";
import {
  getIconImageId,
  pickIconKey,
  registerCivicIcons,
  type ToneKey,
} from "./MapIcons";

type QueueIncident = Incident & { caseCount: number };

interface IncidentDetail {
  incident: Incident;
  cases: Array<{
    serviceRequestId: string;
    requestedAt: string;
    cityStatus: string;
    address: string | null;
    subtype: string | null;
  }>;
  events: Array<{
    id: number;
    actor: string;
    eventType: string;
    payload: Record<string, unknown>;
    createdAt: string;
  }>;
}

const STATUSES: Array<TriageStatus | "ALL"> = [
  "ALL",
  "NEW",
  "TRIAGED",
  "DISPATCHED",
  "RESOLVED",
];

export default function Workbench({
  canTriage,
  demo,
}: {
  canTriage: boolean;
  demo?: DemoSession;
}) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  const [statusFilter, setStatusFilter] = useState<TriageStatus | "ALL">("ALL");
  const [incidents, setIncidents] = useState<QueueIncident[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<IncidentDetail | null>(null);

  // Editable form state
  const [editStatus, setEditStatus] = useState<TriageStatus>("NEW");
  const [editPriority, setEditPriority] = useState<Priority>(2);
  const [editCrew, setEditCrew] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [mobileTab, setMobileTab] = useState<"map" | "queue" | "inspector">(
    "map",
  );

  const filterRef = useRef(statusFilter);
  const viewportRequest = useRef<AbortController | null>(null);
  const detailRequest = useRef<AbortController | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [queueError, setQueueError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [detailError, setDetailError] = useState(false);
  const [clearConflict, setClearConflict] = useState(false);

  const fetchViewportIncidents = useCallback(async () => {
    const map = mapRef.current;
    if (demo) {
      setIncidents(demo.list(filterRef.current, map?.getBounds()));
      setLoading(false);
      return;
    }
    if (!map?.getSource("incidents")) return;
    viewportRequest.current?.abort();
    const controller = new AbortController();
    viewportRequest.current = controller;
    const b = map.getBounds();
    const qs = new URLSearchParams({
      bbox: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].join(","),
    });
    if (filterRef.current !== "ALL") qs.set("status", filterRef.current);
    setLoading(true);
    setQueueError(false);
    try {
      const res = await fetch("/api/incidents?" + qs, {
        signal: controller.signal,
      });
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (!controller.signal.aborted) {
        setIncidents(data.incidents);
        setHasMore(data.hasMore);
      }
    } catch {
      if (!controller.signal.aborted) {
        setHasMore(false);
        setQueueError(true);
        setIncidents([]);
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [demo]);

  const loadDetail = useCallback(
    async (id: string) => {
      detailRequest.current?.abort();
      const controller = new AbortController();
      detailRequest.current = controller;
      setSelectedId(id);
      setDetail(null);
      setDetailError(false);
      setSaveError(null);
      setClearConflict(false);
      try {
        let data: IncidentDetail;
        if (demo) data = demo.detail(id);
        else {
          const res = await fetch("/api/incidents/" + id, {
            signal: controller.signal,
          });
          if (!res.ok) throw new Error();
          data = await res.json();
        }
        if (controller.signal.aborted) return;
        if (data.incident.id !== id) throw new Error();
        setDetail(data);
        setEditStatus(data.incident.triageStatus);
        setEditPriority(data.incident.priority);
        setEditCrew(data.incident.assignedCrew ?? "");
      } catch {
        if (!controller.signal.aborted) setDetailError(true);
      }
    },
    [demo],
  );

  useEffect(() => {
    if (!demo) return;
    setStatusFilter("ALL");
    setMobileTab("queue");
    void loadDetail("demo-0");
  }, [demo, loadDetail]);

  // Initialize MapLibre once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: mapContainerRef.current,
        style: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
        center: [-122.4194, 37.7749],
        zoom: 12.2,
        minZoom: 11.5,
        maxZoom: 19,
        maxBounds: [
          [-122.53, 37.69], // Southwest (Ocean Beach / Daly City border)
          [-122.34, 37.83], // Northeast (Golden Gate / Treasure Island)
        ],
        pitch: 0,
      });
    } catch (error) {
      if (!demo) throw error;
      setMobileTab("queue");
      return;
    }
    map.addControl(new maplibregl.NavigationControl(), "top-right");

    map.on("load", async () => {
      await registerCivicIcons(map);
      if (mapRef.current !== map) return;

      map.addSource("incidents", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addLayer({
        id: "incident-points",
        type: "symbol",
        source: "incidents",
        layout: {
          "icon-image": ["get", "iconId"],
          "icon-size": [
            "interpolate",
            ["linear"],
            ["zoom"],
            11.5,
            0.72,
            16,
            1.05,
          ],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });

      map.on("click", "incident-points", (e) => {
        const feature = e.features?.[0];
        const id = feature?.properties?.id;
        if (!id) return;

        loadDetail(id);

        setMobileTab("inspector");

        if (feature.geometry.type === "Point") {
          const [lng, lat] = feature.geometry.coordinates;
          map.flyTo({
            center: [lng, lat],
            zoom: 16.5,
            duration: 700,
          });
        }
      });

      map.on("mouseenter", "incident-points", () => {
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", "incident-points", () => {
        map.getCanvas().style.cursor = "";
      });

      fetchViewportIncidents();
    });

    mapRef.current = map;
    return () => {
      viewportRequest.current?.abort();
      detailRequest.current?.abort();
      map.remove();
      mapRef.current = null;
    };
  }, [fetchViewportIncidents, loadDetail, demo]);

  // Re-fetch on pan/zoom or filter change
  useEffect(() => {
    const map = mapRef.current;
    filterRef.current = statusFilter;
    void fetchViewportIncidents();
    if (!map) return;
    const onMoveEnd = () => fetchViewportIncidents();
    map.on("moveend", onMoveEnd);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void fetchViewportIncidents();
    }, 60000);
    return () => {
      clearInterval(timer);
      map.off("moveend", onMoveEnd);
    };
  }, [fetchViewportIncidents, statusFilter]);

  // Push incidents into MapLibre GeoJSON source
  useEffect(() => {
    const map = mapRef.current;
    const source = map?.getSource("incidents") as
      maplibregl.GeoJSONSource | undefined;
    if (!source) return;

    const now = Date.now();
    source.setData({
      type: "FeatureCollection",
      features: incidents.map((inc) => {
        const isBreached =
          new Date(inc.slaDueAt).getTime() < now &&
          inc.triageStatus !== "RESOLVED";
        const tone: ToneKey = inc.syncConflict
          ? "conflict"
          : inc.triageStatus === "DISPATCHED"
            ? "dispatched"
            : inc.triageStatus === "RESOLVED"
              ? "resolved"
              : isBreached
                ? "breached"
                : "normal";

        return {
          type: "Feature",
          geometry: { type: "Point", coordinates: [inc.lng, inc.lat] },
          properties: {
            id: inc.id,
            iconId: getIconImageId(
              pickIconKey(inc.category, inc.triageStatus),
              tone,
            ),
          },
        };
      }),
    });
  }, [incidents]);

  async function handleSave() {
    if (!detail || !canTriage || saving || detail.incident.id !== selectedId)
      return;
    const selection = detailRequest.current;
    setSaving(true);
    setSaveError(null);

    const incidentId = detail.incident.id;
    const edit = {
      version: detail.incident.version,
      ...(clearConflict ? { syncConflict: false as const } : {}),
      triageStatus: editStatus,
      priority: editPriority,
      assignedCrew: editCrew.trim() || null,
    };
    try {
      if (demo) {
        const saved = demo.update(incidentId, edit);
        await Promise.all([loadDetail(incidentId), fetchViewportIncidents()]);
        if (!saved)
          setSaveError("Review the latest details before saving again.");
        return;
      }
      const res = await fetch(`/api/incidents/${incidentId}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(edit),
      });

      if (selection !== detailRequest.current) {
        if (res.ok) void fetchViewportIncidents();
        return;
      }
      if (res.status === 409) {
        void loadDetail(incidentId);
        setSaveError(
          "This incident changed. Review the latest details before saving again.",
        );
        return;
      }
      if (res.status === 403) {
        setSaveError("You do not have permission to update incidents.");
        return;
      }
      if (res.status === 401) {
        setSaveError("Your session has expired. Please sign in again.");
        return;
      }
      if (!res.ok) {
        setSaveError("Failed to save changes.");
        return;
      }

      await Promise.all([loadDetail(incidentId), fetchViewportIncidents()]);
    } catch {
      if (selection === detailRequest.current)
        setSaveError("Network error. Failed to save changes.");
    } finally {
      setSaving(false);
    }
  }

  function focusIncident(inc: QueueIncident) {
    loadDetail(inc.id);
    setMobileTab(demo ? "inspector" : "map");
    mapRef.current?.flyTo({
      center: [inc.lng, inc.lat],
      zoom: 16.5,
      duration: 700,
    });
  }

  return (
    <div className="workbench">
      {/* Left Rail: Queue */}
      <aside className={`panel ${mobileTab === "queue" ? "mobile-open" : ""}`}>
        <div className="panel-header">
          <span>SF 311 Triage Queue</span>
          <span className="badge">
            {incidents.length}
            {hasMore ? "+" : ""} in view
          </span>
        </div>
        {demo ? (
          <div className="worker-status">
            Sample data · Changes stay in this tab. Select an incident to assign
            a crew.
          </div>
        ) : (
          <WorkerStatus />
        )}
        <div className="filters">
          {STATUSES.map((s) => (
            <button
              key={s}
              className={`chip ${statusFilter === s ? "active" : ""}`}
              onClick={() => setStatusFilter(s)}
            >
              {s}
            </button>
          ))}
        </div>
        <div className="scroll">
          {queueError ? (
            <button className="chip" onClick={fetchViewportIncidents}>
              Queue unavailable · Retry
            </button>
          ) : (
            !incidents.length && (
              <p role="status">
                {loading ? "Loading incidents…" : "No incidents in view"}
              </p>
            )
          )}
          {incidents.map((inc) => {
            const breached =
              new Date(inc.slaDueAt).getTime() < Date.now() &&
              inc.triageStatus !== "RESOLVED";
            return (
              <button
                key={inc.id}
                className={`card ${selectedId === inc.id ? "selected" : ""}`}
                onClick={() => focusIncident(inc)}
              >
                <div className="card-title">
                  <span>{inc.category}</span>
                  <span className="badge">{inc.caseCount}x</span>
                </div>
                <div className="meta">
                  <span
                    className={`badge ${inc.triageStatus === "DISPATCHED" ? "dispatched" : ""}`}
                  >
                    {inc.triageStatus}
                  </span>
                  {breached && <span className="badge breach">SLA BREACH</span>}
                  {inc.syncConflict && (
                    <span className="badge conflict">CONFLICT</span>
                  )}
                  <span>P{inc.priority}</span>
                  <span>{inc.assignedCrew || "Unassigned"}</span>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Center: MapLibre */}
      <main ref={mapContainerRef} style={{ width: "100%", height: "100%" }} />

      {/* Right Drawer: Detail & Write-Back */}
      <aside
        className={`panel right ${mobileTab === "inspector" ? "mobile-open" : ""}`}
      >
        <div className="panel-header">
          <span>Incident Inspector</span>
          {detail && <span className="badge">v{detail.incident.version}</span>}
        </div>
        <div className="scroll">
          {!detail ? (
            <p style={{ color: "#6b7280", fontSize: 13, padding: 8 }}>
              {selectedId ? (
                detailError ? (
                  <button
                    className="chip"
                    onClick={() => loadDetail(selectedId)}
                  >
                    Incident unavailable · Retry
                  </button>
                ) : (
                  "Loading incident…"
                )
              ) : (
                "Choose a report on the map or in the queue to inspect it."
              )}
            </p>
          ) : (
            <>
              <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>
                {detail.incident.category}
              </div>
              <div className="meta" style={{ marginBottom: 12 }}>
                <span>
                  SLA due: {new Date(detail.incident.slaDueAt).toLocaleString()}
                </span>
              </div>

              {detail.incident.syncConflict && (
                <div className="error-banner">
                  {detail.incident.conflictReason}
                  {canTriage && (
                    <label style={{ display: "block", marginTop: 8 }}>
                      <input
                        type="checkbox"
                        checked={clearConflict}
                        onChange={(event) =>
                          setClearConflict(event.target.checked)
                        }
                      />{" "}
                      Mark reviewed on save
                    </label>
                  )}
                </div>
              )}
              {saveError && <div className="error-banner">{saveError}</div>}

              {canTriage ? (
                <>
                  <label className="field">
                    Status
                    <select
                      value={editStatus}
                      onChange={(e) =>
                        setEditStatus(e.target.value as TriageStatus)
                      }
                    >
                      <option value="NEW">NEW</option>
                      <option value="TRIAGED">TRIAGED</option>
                      <option value="DISPATCHED">DISPATCHED</option>
                      <option value="RESOLVED">RESOLVED</option>
                    </select>
                  </label>

                  <label className="field">
                    Priority
                    <select
                      value={editPriority}
                      onChange={(e) =>
                        setEditPriority(Number(e.target.value) as Priority)
                      }
                    >
                      <option value={1}>P1 - Critical</option>
                      <option value={2}>P2 - High</option>
                      <option value={3}>P3 - Medium</option>
                      <option value={4}>P4 - Low</option>
                    </select>
                  </label>

                  <label className="field">
                    Assigned Crew
                    <input
                      value={editCrew}
                      onChange={(e) => setEditCrew(e.target.value)}
                      placeholder="e.g. DPW-North-3"
                    />
                  </label>

                  <button
                    className="btn"
                    onClick={handleSave}
                    disabled={saving}
                  >
                    {saving ? "Saving..." : "Save Triage Update"}
                  </button>
                </>
              ) : (
                <div className="inspector-readonly">
                  <p className="readonly-note">
                    Read-only access — VIEWER role cannot change triage state.
                  </p>
                  <dl className="detail-list">
                    <div>
                      <dt>Status</dt>
                      <dd>{detail.incident.triageStatus}</dd>
                    </div>
                    <div>
                      <dt>Priority</dt>
                      <dd>{PRIORITY_LABELS[detail.incident.priority]}</dd>
                    </div>
                    <div>
                      <dt>Assigned Crew</dt>
                      <dd>{detail.incident.assignedCrew ?? "Unassigned"}</dd>
                    </div>
                  </dl>
                </div>
              )}

              {demo ? (
                <p role="status" className="worker-status">
                  {detail.incident.version > 1
                    ? "Saved in demo mode. Reset to start over."
                    : "Try changing the priority or assigning a crew."}
                </p>
              ) : (
                <Link
                  className="row-link"
                  href={incidentDetailPath(detail.incident.id)}
                >
                  Open incident record →
                </Link>
              )}

              <div className="section-title">
                Linked 311 Tickets ({detail.cases.length})
              </div>
              {detail.cases.map((c) => (
                <div key={c.serviceRequestId} className="event-row">
                  <div style={{ fontWeight: 600 }}>
                    #{c.serviceRequestId} · {c.cityStatus}
                  </div>
                  <div style={{ color: "#9ca3af" }}>
                    {c.address ?? "No address"}
                  </div>
                </div>
              ))}

              <div className="section-title">
                Audit Log ({detail.events.length})
              </div>
              {detail.events.map((ev) => (
                <div key={ev.id} className="event-row">
                  <div style={{ fontWeight: 600 }}>
                    {ev.eventType} · {ev.actor}
                  </div>
                  <div style={{ color: "#9ca3af" }}>
                    {new Date(ev.createdAt).toLocaleString()}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      </aside>

      <nav className="mobile-nav" aria-label="Workbench views">
        <button
          className={mobileTab === "map" ? "active" : ""}
          onClick={() => setMobileTab("map")}
        >
          Map
        </button>
        <button
          className={mobileTab === "queue" ? "active" : ""}
          onClick={() => setMobileTab("queue")}
        >
          Queue ({incidents.length}
          {hasMore ? "+" : ""})
        </button>
        <button
          className={mobileTab === "inspector" ? "active" : ""}
          onClick={() => setMobileTab("inspector")}
        >
          Inspector
        </button>
      </nav>
    </div>
  );
}
