# SF 311 Incident Triage Workbench

## Architecture Rules (Strict)

- **Modular Monolith:** `src/domain/` (pure types & rules, zero I/O), `src/db/` (sole owner of SQL), `src/worker/` (DataSF SODA ingestion), `src/app/` (Next.js UI + thin API routes), `public/models/` (Blender `.glb` assets).
- **State Ownership:**
  - `raw_311_cases`: ONLY written to by `src/worker/sync.ts`. Never mutated by operators.
  - `incidents` & `incident_cases`: ONLY mutated via `src/db/` repository functions.
  - `incident_events`: Append-only audit log.
- **No Raw SQL in API Routes or UI:** All queries live in `src/db/`.
- **Optimistic Locking:** Every `PATCH` to `incidents` must check `version` and increment it.
- **3D Assets:** Blender `.glb` files in `public/models/` are purely presentational on the MapLibre/Three.js layer.
