import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it } from "vitest";

import { AppShell } from "../../src/react-app/components/AppShell";

afterEach(cleanup);

it("provides the shared navigation and content landmark", () => {
  render(
    <MemoryRouter>
      <AppShell>
        <p>Page content</p>
      </AppShell>
    </MemoryRouter>,
  );

  expect(
    screen.getByRole("link", { name: "Finder" }).getAttribute("href"),
  ).toBe("/");
  expect(
    screen.getByRole("link", { name: "All rooms" }).getAttribute("href"),
  ).toBe("/rooms");
  expect(screen.getByRole("main").id).toBe("main-content");
  expect(screen.getByText("Page content")).toBeTruthy();
});
