import type { ReactNode } from "react";
import { Link, NavLink } from "react-router-dom";

import { DoodleCharacter } from "./DoodleCharacter";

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
        <DoodleCharacter />
        <nav className="primary-nav" aria-label="Primary navigation">
          <NavLink className="nav-item" to="/" end>
            Finder
          </NavLink>
          <NavLink className="nav-item" to="/rooms">
            All rooms
          </NavLink>
        </nav>
      </header>
      <main id="main-content">{children}</main>
    </div>
  );
}
