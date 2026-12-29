"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { Incident, Priority, TriageStatus } from "@/domain/types";
import { createIncident3DLayer, type Incident3DLayer } from "./ThreeDLayer";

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

export default function Workbench() {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const threeLayerRef = useRef<Incident3DLayer | null>(null);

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

  const fetchViewportIncidents = useCallback(async () => {
    const map = mapRef.current;
    if (!map) return;
    const b = map.getBounds();
    const bbox = `${b.getWest()},${b.getSouth()},${b.getEast()},${b.getNorth()}`;
    const qs = new URLSearchParams({ bbox });
    if (statusFilter !== "ALL") qs.set("status", statusFilter);

    const res = await fetch(`/api/incidents?${qs.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    setIncidents(data.incidents ?? []);
  }, [statusFilter]);

  const loadDetail = useCallback(async (id: string) => {
    setSelectedId(id);
    setSaveError(null);
    const res = await fetch(`/api/incidents/${id}`);
    if (!res.ok) return;
    const data: IncidentDetail = await res.json();
    setDetail(data);
    setEditStatus(data.incident.triageStatus);
    setEditPriority(data.incident.priority);
    setEditCrew(data.incident.assignedCrew ?? "");
  }, []);

  // Initialize MapLibre once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");
    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
      center: [-122.4194, 37.7749],
      zoom: 12.2,
      minZoom: 11.5, // Prevents zooming out past SF
      maxZoom: 20, // Allows street-level 3D inspection
      maxBounds: [
        [-122.53, 37.69], // Southwest (Ocean Beach / Daly City border)
        [-122.34, 37.83], // Northeast (Golden Gate / Treasure Island)
      ],
      pitch: 45,
    });

    map.addControl(new maplibregl.NavigationControl(), "top-right");

    map.on("load", () => {
      map.addSource("incidents", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addLayer({
        id: "incident-points",
        type: "circle",
        source: "incidents",
        paint: {
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["get", "caseCount"],
            1,
            6,
            5,
            14,
          ],
          "circle-color": [
            "case",
            ["get", "syncConflict"],
            "#d97706",
            ["get", "isBreached"],
            "#b91c1c",
            ["==", ["get", "triageStatus"], "DISPATCHED"],
            "#0f2b5b",
            ["==", ["get", "triageStatus"], "RESOLVED"],
            "#059669",
            "#334155",
          ],
          "circle-stroke-width": 2,
          "circle-stroke-color": "#ffffff",
          "circle-opacity": 0.92,
        },
      });

      const threeLayer = createIncident3DLayer();
      map.addLayer(threeLayer);
      threeLayerRef.current = threeLayer;

      map.on("click", "incident-points", (e) => {
        const feature = e.features?.[0];
        const id = feature?.properties?.id;
        if (!id) return;

        loadDetail(id);
        setSelectedId(id);
        setMobileTab("inspector");

        if (feature.geometry.type === "Point") {
          const [lng, lat] = feature.geometry.coordinates;
          map.flyTo({
            center: [lng, lat],
            zoom: 18.5,
            pitch: 65,
            duration: 900,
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
      map.remove();
      mapRef.current = null;
    };
  }, [fetchViewportIncidents, loadDetail]);

  // Re-fetch on pan/zoom or filter change
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const onMoveEnd = () => fetchViewportIncidents();
    map.on("moveend", onMoveEnd);
    if (map.loaded()) fetchViewportIncidents();
    return () => {
      map.off("moveend", onMoveEnd);
    };
  }, [fetchViewportIncidents]);

  // Push incidents into MapLibre GeoJSON source
  useEffect(() => {
    const map = mapRef.current;
    const source = map?.getSource("incidents") as
      | maplibregl.GeoJSONSource
      | undefined;
    if (!source) return;

    const now = Date.now();
    source.setData({
      type: "FeatureCollection",
      features: incidents.map((inc) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [inc.lng, inc.lat] },
        properties: {
          id: inc.id,
          caseCount: inc.caseCount,
          triageStatus: inc.triageStatus,
          syncConflict: inc.syncConflict,
          isBreached:
            new Date(inc.slaDueAt).getTime() < now &&
            inc.triageStatus !== "RESOLVED",
        },
      })),
    });
    threeLayerRef.current?.setIncidents(incidents);
  }, [incidents]);

  async function handleSave() {
    if (!detail) return;
    setSaving(true);
    setSaveError(null);

    const res = await fetch(`/api/incidents/${detail.incident.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        version: detail.incident.version,
        triageStatus: editStatus,
        priority: editPriority,
        assignedCrew: editCrew.trim() || null,
        actor: "operator:nitish",
      }),
    });

    setSaving(false);
    if (res.status === 409) {
      setSaveError(
        "Version conflict: another operator updated this incident. Reloading...",
      );
      await loadDetail(detail.incident.id);
      return;
    }
    if (!res.ok) {
      setSaveError("Failed to save changes.");
      return;
    }

    await Promise.all([
      loadDetail(detail.incident.id),
      fetchViewportIncidents(),
    ]);
  }

  function focusIncident(inc: QueueIncident) {
    loadDetail(inc.id);
    mapRef.current?.flyTo({
      center: [inc.lng, inc.lat],
      zoom: 18.5,
      pitch: 65,
      duration: 900,
    });
  }
  return (
    <div className="workbench">
      {/* Left Rail: Queue */}
      <aside className={`panel ${mobileTab === "queue" ? "mobile-open" : ""}`}>
        <div className="panel-header">
          <span>SF 311 Triage Queue</span>
          <span className="badge">{incidents.length} in view</span>
        </div>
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
              Click any incident on the map or queue to inspect linked 311
              tickets and dispatch a crew.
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
                </div>
              )}
              {saveError && <div className="error-banner">{saveError}</div>}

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

              <button className="btn" onClick={handleSave} disabled={saving}>
                {saving ? "Saving..." : "Save Triage Update"}
              </button>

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
          Queue ({incidents.length})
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
