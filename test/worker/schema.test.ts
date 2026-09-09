import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("versioned D1 schema", () => {
  it("seeds the active dataset state", async () => {
    const { results } = await env.DB.prepare(
      "SELECT key, value FROM app_state",
    ).all<{ key: string; value: string | null }>();

    expect(results).toEqual([{ key: "active_dataset_id", value: null }]);
  });
});
