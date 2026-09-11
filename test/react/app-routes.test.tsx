import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MemoryRouter } from "react-router-dom";
import App from "../../src/react-app/App";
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
