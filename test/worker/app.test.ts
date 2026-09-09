import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import app from "../../src/worker/app";

describe("worker app", () => {
  it("returns a JSON health response", async () => {
    const response = await app.request("http://local.test/api/health");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok" });
  });

  it("routes API requests through the configured worker entrypoint", async () => {
    const response = await SELF.fetch("http://local.test/api/health");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    await expect(response.json()).resolves.toEqual({ status: "ok" });
  });
});
