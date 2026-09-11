import type { ReactNode } from "react";
import { Link } from "react-router-dom";

type AppShellProps = {
  children: ReactNode;
};

export function AppShell({ children }: AppShellProps) {
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <header className="app-header">
        <Link className="wordmark" to="/" aria-label="where got empty room?">
          where got empty room?
        </Link>
        <nav className="primary-nav" aria-label="Primary navigation">
          <Link className="nav-item" to="/">
            Finder
          </Link>
          <Link className="nav-item" to="/rooms">
            All rooms
          </Link>
        </nav>
      </header>
      <main id="main-content">{children}</main>
    </div>
  );
}
