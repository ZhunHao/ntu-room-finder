import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";

const datasetIds = new Set<string>();

async function seedActiveDataset(datasetId: string, acadsem = "2026;1") {
  datasetIds.add(datasetId);
  await env.DB.prepare(
    `INSERT INTO dataset_versions (
      dataset_id, acadsem, state, source_timestamp, content_sha256,
      manifest_json, created_at, activated_at
    ) VALUES (?, ?, 'active', '2026-09-08T10:00:00Z', ?, '{}',
      '2026-09-08T10:00:00Z', '2026-09-08T10:00:00Z')`,
  )
    .bind(datasetId, acadsem, `status-sha-${datasetId}`)
    .run();
  await env.DB.prepare(
    "UPDATE app_state SET value = ? WHERE key = 'active_dataset_id'",
  )
    .bind(datasetId)
    .run();
}

async function seedCalendarDay(
  datasetId: string,
  date: string,
  coverageStatus: "supported" | "unsupported" = "supported",
) {
  await env.DB.prepare(
    `INSERT INTO calendar_days (
      dataset_id, date, weekday, teaching_week, period_type, coverage_status
    ) VALUES (?, ?, 'TUE', ?, ?, ?)`,
  )
    .bind(
      datasetId,
      date,
      coverageStatus === "supported" ? 2 : null,
      coverageStatus === "supported" ? "teaching" : "recess",
      coverageStatus,
    )
    .run();
}

afterEach(async () => {
  await env.DB.prepare(
    "UPDATE app_state SET value = NULL WHERE key = 'active_dataset_id'",
  ).run();
  for (const datasetId of datasetIds) {
    await env.DB.prepare("DELETE FROM dataset_versions WHERE dataset_id = ?")
      .bind(datasetId)
      .run();
  }
  datasetIds.clear();
});

describe("GET /api/status", () => {
  it("returns active dataset and supported calendar status", async () => {
    const datasetId = "status-supported";
    await seedActiveDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-08");

    const response = await SELF.fetch(
      "http://local.test/api/status?date=2026-09-08",
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      meta: {
        datasetId,
        acadsem: "2026;1",
        sourceTimestamp: "2026-09-08T10:00:00Z",
        basis: "class_timetable",
      },
      date: "2026-09-08",
      teachingWeek: 2,
      weekday: "TUE",
      periodType: "teaching",
      coverageStatus: "supported",
    });
  });

  it.each([
    ["2026;1", "2026-07-01"],
    ["2026;1", "2026-12-31"],
    ["2026;2", "2027-01-01"],
    ["2026;2", "2027-03-15"],
    ["2026;2", "2027-06-30"],
  ])("accepts %s calendar boundary %s", async (acadsem, date) => {
    const datasetId = `status-boundary-${acadsem.replace(";", "-")}-${date}`;
    await seedActiveDataset(datasetId, acadsem);
    await seedCalendarDay(datasetId, date);

    const response = await SELF.fetch(
      `http://local.test/api/status?date=${date}`,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      meta: { acadsem },
      date,
      coverageStatus: "supported",
    });
  });

  it.each([
    ["2026;1", "2026-06-30"],
    ["2026;2", "2027-07-01"],
  ])("rejects %s date %s outside its half-year", async (acadsem, date) => {
    const datasetId = `status-outside-window-${acadsem.replace(";", "-")}`;
    await seedActiveDataset(datasetId, acadsem);
    await seedCalendarDay(datasetId, date);

    const response = await SELF.fetch(
      `http://local.test/api/status?date=${date}`,
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "DATASET_UNAVAILABLE" },
    });
  });

  it("returns explicit unsupported calendar status", async () => {
    const datasetId = "status-unsupported";
    await seedActiveDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-09", "unsupported");

    const response = await SELF.fetch(
      "http://local.test/api/status?date=2026-09-09",
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      date: "2026-09-09",
      teachingWeek: null,
      coverageStatus: "unsupported",
    });
  });

  it.each([
    ["noncanonical weekday", "Monday", 2],
    ["empty weekday", "", 2],
    ["Sunday teaching", "SUN", 2],
    ["week zero", "MON", 0],
    ["week fourteen", "MON", 14],
    ["week thirty-one", "MON", 31],
  ])(
    "fails closed for supported calendar rows with %s",
    async (caseName, weekday, teachingWeek) => {
      const datasetId = `status-invalid-calendar-${caseName.replaceAll(" ", "-")}`;
      await seedActiveDataset(datasetId);
      await seedCalendarDay(datasetId, "2026-09-08");
      await env.DB.prepare(
        `UPDATE calendar_days
         SET weekday = ?, teaching_week = ?
         WHERE dataset_id = ? AND date = '2026-09-08'`,
      )
        .bind(weekday, teachingWeek, datasetId)
        .run();

      const response = await SELF.fetch(
        "http://local.test/api/status?date=2026-09-08",
      );

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "CALENDAR_UNAVAILABLE" },
      });
    },
  );

  it("allows Sunday with no teaching week when coverage is unsupported", async () => {
    const datasetId = "status-unsupported-sunday";
    await seedActiveDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-20", "unsupported");
    await env.DB.prepare(
      `UPDATE calendar_days SET weekday = 'SUN'
       WHERE dataset_id = ? AND date = '2026-09-20'`,
    )
      .bind(datasetId)
      .run();

    const response = await SELF.fetch(
      "http://local.test/api/status?date=2026-09-20",
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      weekday: "SUN",
      teachingWeek: null,
      coverageStatus: "unsupported",
    });
  });

  it.each([
    ["2026-02-30", "INVALID_DATE"],
    ["0050-02-29", "INVALID_DATE"],
    ["09-08-2026", "INVALID_DATE"],
    ["2026-09-08&date=2026-09-09", "INVALID_DATE"],
  ])("rejects invalid or duplicate date %s", async (query, code) => {
    const response = await SELF.fetch(
      `http://local.test/api/status?date=${query}`,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code } });
  });

  it.each(["0050-01-01", "0000-02-29"])(
    "reads the year of %s literally, as the browser does",
    async (date) => {
      await seedActiveDataset(`status-literal-year-${date}`);

      const response = await SELF.fetch(
        `http://local.test/api/status?date=${date}`,
      );

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "DATASET_UNAVAILABLE" },
      });
    },
  );

  it("fails closed when the requested date is outside the active semester", async () => {
    await seedActiveDataset("status-wrong-semester");

    const response = await SELF.fetch(
      "http://local.test/api/status?date=2027-01-12",
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "DATASET_UNAVAILABLE",
        message:
          "The active room dataset does not cover the requested semester",
      },
    });
  });

  it("fails closed when same-semester calendar coverage is missing", async () => {
    await seedActiveDataset("status-missing-calendar");

    const response = await SELF.fetch(
      "http://local.test/api/status?date=2026-09-10",
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "CALENDAR_UNAVAILABLE" },
    });
  });

  it("fails closed when the active acadsem is malformed", async () => {
    await seedActiveDataset("status-malformed-acadsem", "AY2026-27-S1");

    const response = await SELF.fetch(
      "http://local.test/api/status?date=2026-09-08",
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "DATASET_UNAVAILABLE" },
    });
  });

  it("fails closed when active dataset metadata is malformed", async () => {
    const datasetId = "status-malformed-dataset";
    await seedActiveDataset(datasetId);
    await env.DB.prepare(
      "UPDATE dataset_versions SET source_timestamp = X'00' WHERE dataset_id = ?",
    )
      .bind(datasetId)
      .run();

    const response = await SELF.fetch(
      "http://local.test/api/status?date=2026-09-08",
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "DATASET_UNAVAILABLE" },
    });
  });

  it("redacts unexpected database boundary failures", async () => {
    const datasetId = "status-malformed-calendar";
    await seedActiveDataset(datasetId);
    await seedCalendarDay(datasetId, "2026-09-08");
    await env.DB.prepare(
      `UPDATE calendar_days SET period_type = X'00'
       WHERE dataset_id = ? AND date = '2026-09-08'`,
    )
      .bind(datasetId)
      .run();

    const response = await SELF.fetch(
      "http://local.test/api/status?date=2026-09-08",
    );

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    });
    expect(JSON.stringify(body)).not.toContain("Zod");
  });
});
