import type { ReactNode } from "react";
import { ProjectBriefing } from "./ProjectBriefing";

export default function AuthLayout({
  children,
}: {
  children: ReactNode;
}): React.JSX.Element {
  return (
    <main className="auth-shell">
      <div className="auth-layout">
        <div className="auth-frame">
          <header className="auth-masthead">
            <span className="auth-eyebrow">
              SF 311 · Civic Incident Workbench
            </span>
          </header>
          {children}
          <footer className="auth-footer">
            An independent concept for the City of San Francisco · Not
            affiliated with the City &amp; County of San Francisco · Built with
            public data from DataSF
          </footer>
        </div>
        <ProjectBriefing />
        <footer className="auth-credits">
          <p>
            Built by{" "}
            <a
              href="https://github.com/netshcodes"
              target="_blank"
              rel="noopener noreferrer"
            >
              @netshcodes
            </a>
          </p>
          <p>
            Data from:{" "}
            <a
              href="https://data.sfgov.org/City-Infrastructure/311-Cases/vw6y-z8j6"
              target="_blank"
              rel="noopener noreferrer"
            >
              DataSF 311 Service Requests
            </a>
          </p>
        </footer>
      </div>
    </main>
  );
}
