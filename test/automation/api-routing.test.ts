// @vitest-environment node

import { request } from "undici";
import { expect, it } from "vitest";
import { createServer } from "vite";

it("routes API navigation requests through the worker", async () => {
  const server = await createServer({
    configFile: "vite.config.ts",
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0 },
  });

  try {
    await server.listen();
    const baseUrl = server.resolvedUrls?.local[0];
    expect(baseUrl).toBeDefined();

    const response = await request(new URL("/api/health", baseUrl), {
      headers: { "Sec-Fetch-Mode": "navigate" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    await expect(response.body.json()).resolves.toEqual({ status: "ok" });
  } finally {
    await server.close();
  }
  // Vite starts a local Worker runtime; allow startup under concurrent test load.
}, 30_000);
