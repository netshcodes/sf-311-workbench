import type { Metadata } from "next";
import Link from "next/link";
import styles from "./about.module.css";

export const metadata: Metadata = {
  title: "How it’s built — SF 311 Workbench",
  description:
    "Follow a San Francisco 311 report from DataSF through PostGIS clustering to the dispatch map.",
};

const stages = [
  [
    "Ingest the reports",
    "TypeScript · DataSF",
    "A scheduled worker reads public 311 requests in batches of 1,000. It saves each batch in PostgreSQL and records a checkpoint so an interrupted import can resume. Updated reports return to the processing queue.",
  ],
  [
    "Group nearby cases",
    "PostgreSQL · PostGIS",
    "For each new report, PostGIS looks for the nearest unresolved incident in the same category within 75 meters. The report must fall within 48 hours of every linked case. A match updates the center point and keeps the earliest response deadline.",
  ],
  [
    "Dispatch a crew",
    "Next.js · React · MapLibre GL",
    "Moving the map changes the area sent to the incident API. The queue and markers share those results. Select a marker to see linked reports, change priority, assign a crew and review the incident history.",
  ],
  [
    "Protect concurrent edits",
    "Version checks · Transactions",
    "Each save includes the version the dispatcher saw. If another dispatcher or the clustering worker has changed the incident, the API returns a 409 conflict and reloads the current details. A successful update and its audit event commit together.",
  ],
  [
    "Control access",
    "Sessions · Role checks",
    "The server checks the current session and role on protected requests. Viewers can inspect incidents, dispatchers can update them, and admins can manage accounts and revoke sessions. The public demo keeps its sample data in browser memory.",
  ],
];
export default function AboutPage() {
  return (
    <main className={styles.page}>
      <nav aria-label="Project">
        <Link className="app-brand" href="/">
          SF 311 <span className="app-brand-sub">Dispatch Workbench</span>
        </Link>
        <Link href="/login">Sign in</Link>
        <Link href="/demo">Try demo mode →</Link>
      </nav>
      <header>
        <p className="auth-kicker">How it’s built</p>
        <h1>From 311 reports to a single dispatch.</h1>
        <p>
          Three people report a broken streetlight on the same block. A
          dispatcher needs one crew assignment and a way to trace all three
          reports. That’s the problem this San Francisco workbench solves.
        </p>
      </header>
      <figure>
        <figcaption>Example · Market Street &amp; 9th Street</figcaption>
        <div className={styles.flow}>
          <div className={styles.reports}>
            <span>08:12 · Streetlight out</span>
            <span>08:25 · Streetlight out</span>
            <span>08:47 · Streetlight out</span>
          </div>
          <div className={styles.match}>
            <strong>32 m apart</strong>35 minutes
          </div>
          <div className={styles.result}>
            <strong>1 incident</strong>3 linked reports · 1 crew
          </div>
        </div>
      </figure>
      <section aria-labelledby="pipeline">
        <h2 id="pipeline">Inside the workbench</h2>
        {stages.map(([title, tools, body], i) => (
          <article key={title}>
            <span>0{i + 1}</span>
            <div>
              <h3>{title}</h3>
              <small>{tools}</small>
            </div>
            <p>{body}</p>
          </article>
        ))}
      </section>
      <footer>
        <div>
          <h2>Try the dispatcher’s role</h2>
          <p>
            Open the streetlight incident, assign a crew and save. Check the
            audit log to see your update. Reset the demo at any time.
          </p>
          <Link href="/demo">Open demo mode →</Link>
        </div>
        <div>
          <h3>Project links</h3>
          <a href="https://github.com/netshcodes/sf-311-workbench">
            Source code on GitHub ↗
          </a>
          <a href="https://data.sfgov.org/City-Infrastructure/311-Cases/vw6y-z8j6">
            DataSF 311 requests ↗
          </a>
          <a href="https://github.com/netshcodes">Built by @netshcodes ↗</a>
        </div>
      </footer>
      <p className={styles.note}>
        An independent project using public data. The City and County of San
        Francisco does not operate this workbench.
      </p>
    </main>
  );
}
