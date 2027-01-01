# SF 311 Incident Triage Workbench

A civic operations workbench that turns live San Francisco 311 service requests into triage-ready incidents for dispatch teams.

Built with **Next.js (App Router)**, **PostgreSQL + PostGIS**, and **MapLibre GL**. It ingests DataSF 311 cases, clusters them spatially and temporally into operational incidents, and gives staff a map-based workbench to triage, assign, and track them under role-based access control (RBAC).

---

## Features

- **DataSF ingestion** — pulls 311 service requests from the DataSF SODA dataset (`vw6y-z8j6`) into Postgres with a resumable sync watermark.
- **Spatial-temporal clustering** — groups same-category cases within 75 m and 48 h into incidents with category-based SLA deadlines.
- **Dispatch workbench** — three-pane UI (incident queue, MapLibre map, inspector) with viewport fetching, status/priority/crew triage updates, and linked cases + audit timeline.
- **Optimistic locking** — every incident update checks and increments `version`; stale updates return `409 CONFLICT`.
- **Searchable incident views** — filterable incident list and detailed incident pages with linked 311 cases and an append-only timeline.
- **Zero-trust RBAC** — DB-backed opaque sessions (SHA-256 hashed at rest), live role/active-state checks on every request, and `VIEWER` / `DISPATCHER` / `ADMIN` roles.
- **Admin portal** — role management, account activation, session revocation, last-admin anti-lockout guard, and a live audit feed.

---

## Tech stack

| Layer | Choice |
|---|---|
| Framework | Next.js `^16.5.3` (App Router), React `^19.3.1`, TypeScript `^7.1.2` (strict, ESM) |
| Database | PostgreSQL + PostGIS (`postgis/postgis:16-3.4` via Docker), `pg` driver |
| Map | MapLibre GL `^6.23.1` (Carto Positron, SF bounds locked) |
| Styling | Plain CSS design tokens (`src/app/globals.css`), Inter + Newsreader via `next/font/google` |
| Tooling | `tsx` for CLIs, Vitest for unit and DB integration tests |
| Runtime | Node.js 24 |

---

## Getting started

### Prerequisites

- Node.js 24 and npm
- Docker (for the bundled PostGIS 16 service) — or any reachable PostgreSQL instance with PostGIS

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment

Use `.env.local.example` as a reference. Both `.env` and `.env.local` are gitignored.

- Put `DATABASE_URL` in **`.env`** — the CLI scripts (`db:migrate`, `sync`, `cluster`, `seed:admin`) load `.env` via `dotenv`, while the Next.js app loads `.env.local` and `.env` automatically. Alternatively, export the variables in your shell.
- Put `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` in `.env.local` or `.env` (the seed CLI loads `.env.local` first, then `.env`).

```bash
# .env
DATABASE_URL=postgres://postgres:postgres@localhost:5432/sf311

# .env.local (or .env)
BOOTSTRAP_ADMIN_EMAIL=admin@sfgov.org
BOOTSTRAP_ADMIN_PASSWORD=replace-with-a-12-plus-char-Strong-Passw0rd!
```

| Variable | Required | Used by | Purpose |
|---|---|---|---|
| `DATABASE_URL` | Yes | app, CLIs, `build`, `test:db` | Postgres connection string, e.g. `postgres://postgres:postgres@localhost:5432/sf311` |
| `BOOTSTRAP_ADMIN_EMAIL` | Yes (seed) | `npm run seed:admin` | Email for the bootstrap `ADMIN` account |
| `BOOTSTRAP_ADMIN_PASSWORD` | Yes (seed) | `npm run seed:admin` | Strong password (12–128 chars, upper/lower/digit/symbol) |
| `DATASF_APP_TOKEN` | No | `npm run sync` | Optional Socrata app token for the DataSF API |
| `CLUSTER_LIMIT` | No | `npm run cluster` | Max raw cases to cluster per run (default `2000`) |
| `NODE_ENV` | No | session cookies | `production` enables the `Secure` cookie flag |

> `DATABASE_URL` must be present when the app imports `src/db/client.ts` — this includes `npm run build` and `npm run db:migrate`. The migration runner loads `.env` only, so keep `DATABASE_URL` there or export it in your shell.

### 3. Start PostGIS

```bash
docker compose up -d db
```

This starts `sf311_postgis` on port `5432` with database `sf311`. On a fresh volume, `db/init.sql` and the migrations run automatically via `/docker-entrypoint-initdb.d`.

### 4. Run migrations and seed the first admin

```bash
npm run db:migrate
npm run seed:admin
```

- `db:migrate` applies pending `db/migrations/*.sql` files and records them in `schema_migrations`.
- `seed:admin` idempotently creates or promotes an active `ADMIN` from `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD`.

### 5. Start the app

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). `/` redirects to `/dispatch` when signed in, otherwise to `/login`. Sign in with the seeded admin account, or sign up — new accounts are always created as read-only `VIEWER`s.

### 6. Ingest data (optional)

```bash
npm run sync      # fetch DataSF 311 cases into raw_311_cases
npm run cluster   # cluster raw cases into incidents
```

For a continuous demo, run `npm run worker` in a second terminal. It syncs immediately, processes up to `CLUSTER_LIMIT` pending reports, then waits 15 minutes before repeating. Set `WORKER_INTERVAL_MINUTES` to an integer from 1 to 1440 to change the delay. Ctrl+C stops the scheduler after the active job finishes. No background service is installed.

**Local Docker demo** — if your .env normally points to a hosted database, export the local URL in **both terminals** before running the app and worker. Run migrations once before starting either process.

```bash
export DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/sf311
npm run db:migrate
npm run dev
```

```bash
export DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/sf311
WORKER_INTERVAL_MINUTES=1 npm run worker
```

Run `npm run worker:status` with the same database URL to see the pending count and last run of each job. The Dispatch queue checks the permission-protected `/api/worker-health` every 30 seconds. It shows the last completed successful ingestion in Pacific time, even if a later attempt failed. A running job without a heartbeat for five minutes is marked stalled and can be retried. Each CLI prints JSON logs.

Migration 002 queues existing geocoded reports once, including linked reports for conflict checks. Subsequent runs process new and changed reports first-in, first-out. Each cluster spans at most 48 hours of report timestamps for new assignments. Existing links are preserved. Previously imported timestamps are not retroactively converted. New DataSF wall times use America/Los_Angeles.

---

## Available scripts

| Script | Description |
|---|---|
| `npm run check` | ESLint, Prettier check, TypeScript, and unit tests |
| `npm run format` | Apply Prettier to source files and tool configs |
| `npm run worker` | Run the local scheduler |
| `npm run worker:status` | Print worker health and pending case count |
| `npm run dev` | Start the Next.js dev server at `http://localhost:3000` |
| `npm run build` | Production build (requires `DATABASE_URL`) |
| `npm run start` | Serve the production build |
| `npm run db:migrate` | Apply pending database migrations |
| `npm run seed:admin` | Create or promote the bootstrap `ADMIN` from env |
| `npm run sync` | Pull DataSF 311 cases into `raw_311_cases` |
| `npm run cluster` | Cluster raw cases into `incidents` |
| `npm test` | Run DB-free unit tests (Vitest) |
| `npm run test:db` | Run DB integration tests against live Postgres |

---

## Architecture

This is a modular monolith. Module boundaries are strict (see `CLAUDE.md`):

- **`src/domain/`** — pure types and rules; zero I/O.
- **`src/db/`** — sole owner of SQL. All queries live here.
- **`src/worker/`** — DataSF SODA ingestion (`sync.ts`) and clustering (`cluster.ts`).
- **`src/auth/`** — sessions, password hashing, RBAC policy, HTTP guards, and seed CLI.
- **`src/incidents/`**, **`src/admin/`** — HTTP/service/runtime layering for incidents and admin APIs.
- **`src/app/`** — Next.js App Router pages and thin API route handlers.
- **`src/components/`** — client UI (workbench, nav, map icons).

### State ownership

- `raw_311_cases` stores DataSF reports and the pending timestamp managed by the workers. Operators never mutate it.
- `incidents` and `incident_cases` are mutated only via repository functions in `src/db/`.
- `incident_events` is an append-only audit log.
- Every `PATCH` to `incidents` checks and increments `version`; stale versions fail with `409 CONFLICT`.

### Data model

| Table | Purpose |
|---|---|
| `raw_311_cases` | Raw DataSF tickets keyed by `service_request_id`, with geometry and raw payload |
| `incidents` | Operational incidents with centroid, triage status, priority, crew, SLA due, version |
| `incident_cases` | Join table linking raw cases to incidents (`AUTO` or `MANUAL_MERGE`) |
| `incident_events` | Append-only audit trail for incident lifecycle events |
| `worker_health` | Last run, heartbeat and successful completion by job |
| `sync_watermarks` | Per-dataset cursor for ingestion |
| `users` | Accounts with email, password hash, role, and active flag |
| `sessions` | Opaque session tokens stored as SHA-256 hashes with expiry and revocation |
| `role_audit_log` | Append-only audit log for auth and RBAC changes |
| `schema_migrations` | Applied migration tracking |

SLA deadlines by category: **12 h** for hazard/sewer/damaged, **24 h** for encampment/cleaning/abandoned, **72 h** for graffiti/streetlight, **48 h** default.

---

## Roles and permissions

| Permission | VIEWER | DISPATCHER | ADMIN |
|---|:---:|:---:|:---:|
| `incidents:read` | Yes | Yes | Yes |
| `incidents:update` | — | Yes | Yes |
| `admin:users:read` | — | — | Yes |
| `admin:users:manage` | — | — | Yes |

- Signup always creates a `VIEWER`; roles can only be changed by an `ADMIN`.
- Sessions use the `sf311_session` cookie (`HttpOnly`, `SameSite=Lax`, 8-hour TTL). The raw token is never stored — only its SHA-256 hash.
- Role and active state are re-checked from the database on every request, so demotions, deactivations, and session revocations take effect immediately.
- The last active `ADMIN` cannot be demoted or deactivated (`409 LAST_ADMIN_PROTECTED`).

---

## Routes

### Pages

| Route | Access | Description |
|---|---|---|
| `/` | Public | Redirects to `/dispatch` when signed in, otherwise `/login` |
| `/login` | Public | Login form with project briefing panel |
| `/signup` | Public | Create a `VIEWER` account |
| `/dispatch` | Signed in | Three-pane workbench: incident queue, MapLibre map, inspector. Triage editing for `DISPATCHER`/`ADMIN`; read-only for `VIEWER` |
| `/incidents` | Signed in | Searchable/filterable incident table (`q`, `status`, `priority`, `crew`) |
| `/incidents/[id]` | Signed in | Incident detail with summary, linked 311 cases, and audit timeline |
| `/admin/users` | `ADMIN` | User management, session revocation, and live role audit feed |

### API

All error responses use the `{ error, code }` envelope. Protected handlers require a live session and the listed permission; responses carry `Cache-Control: no-store`.

| Method & path | Access | Purpose |
|---|---|---|
| `POST /api/auth/signup` | Public | Create a `VIEWER` account and start a session |
| `POST /api/auth/login` | Public | Authenticate and start a session |
| `POST /api/auth/logout` | Cookie optional | Revoke the session and clear the cookie |
| `GET /api/auth/me` | Session | Return the current user (`{id, email, role, isActive}`) |
| `GET /api/worker-health` | `incidents:read` | Last successful jobs, current states and pending count |
| `GET /api/incidents` | `incidents:read` | List incidents in a `bbox` (optional) with optional `status` filter |
| `GET /api/incidents/[id]` | `incidents:read` | Get one incident with its linked cases and events |
| `PATCH /api/incidents/[id]` | `incidents:update` | Update triage fields with optimistic locking (`version`) |
| `GET /api/admin/users` | `admin:users:read` | List users and recent role audit entries |
| `PATCH /api/admin/users/[id]` | `admin:users:manage` | Change a user's role and/or active state |
| `POST /api/admin/users/[id]/revoke-sessions` | `admin:users:manage` | Revoke all active sessions for a user |

---

## Testing

```bash
npm run check     # lint, formatting, types and unit tests
npm test          # unit tests — no database required
npm run test:db   # DB integration tests — requires live Postgres (DATABASE_URL)
```

Unit tests use injected in-memory fakes and cover password hashing/strength, sessions, RBAC policy, auth HTTP/service behavior, incident HTTP authorization and optimistic locking, and admin operations. DB integration tests run against the live database and clean up their own rows.

---

## Project structure

```
.
├── db/
│   ├── init.sql                  # Core schema + seed watermark
│   └── migrations/               # Versioned SQL migrations
├── public/                       # MapLibre worker/shared bundles
├── src/
│   ├── app/                      # Next.js App Router: pages + API routes
│   │   ├── (auth)/               # login, signup, project briefing
│   │   ├── (app)/                # authenticated shell: dispatch, incidents, admin
│   │   └── api/                  # auth, incidents, admin route handlers
│   ├── auth/                     # Sessions, passwords, RBAC, HTTP guards, seed CLI
│   ├── db/                       # SQL client, migrations, repositories, DB tests
│   ├── domain/                   # Pure types and rules (zero I/O)
│   ├── worker/                   # DataSF sync and incident clustering CLIs
│   ├── incidents/                # Incidents HTTP/service/runtime layering
│   ├── admin/                    # Admin HTTP/service/runtime layering
│   └── components/               # Workbench, nav, map icons
├── docker-compose.yml            # PostGIS 16 service
├── vitest.config.ts              # Unit test config
├── vitest.db.config.ts           # DB integration test config
└── CLAUDE.md                     # Architecture rules
```

---

## Notes and limitations

- The scheduler runs only while the worker process is open.
- Not implemented: password reset/change, email verification, rate limiting, SSO/MFA, user invites/deletion, CSV export, audit pagination, websockets/SSE.
- `npm run build` requires `DATABASE_URL` to be present at import time.
- Pages are rendered dynamically (`force-dynamic`); there is no component/DOM test suite.

---

## License

Released under the [MIT License](LICENSE) — you are free to use, copy, modify, and distribute this software (including commercially), provided you keep the copyright notice and license text with any copy or substantial portion of it.
