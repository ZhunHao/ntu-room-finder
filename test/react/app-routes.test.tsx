import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import App from "../../src/react-app/App";
vi.mock("../../src/react-app/api/client", async (original) => ({
  ...(await original<typeof import("../../src/react-app/api/client")>()),
  getVenues: vi.fn(() => new Promise(() => {})),
  getVenue: vi.fn(() => new Promise(() => {})),
  getBuildings: vi.fn(() => new Promise(() => {})),
  getStatus: vi.fn(() => new Promise(() => {})),
  getAvailableVenues: vi.fn(() => new Promise(() => {})),
}));
afterEach(cleanup);
it.each([
  ["/", "Find a room"],
  ["/rooms", "Room directory"],
  ["/rooms/abc", "Room details"],
  ["/missing", "Find a room"],
])("routes %s", (path, heading) => {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
  expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
});
