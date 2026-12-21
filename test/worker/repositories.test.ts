import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { parseCalendarDay } from "../../src/worker/repositories/calendar";
import {
  getActiveDataset,
  getActiveDatasetWithCalendarRow,
} from "../../src/worker/repositories/datasets";
import { ApiError } from "../../src/worker/errors";

const fixtureDatasetIds = new Set<string>();

type DatasetState = "candidate" | "active" | "failed" | "retained";

async function insertDataset(
  datasetId: string,
  state: DatasetState,
  sourceTimestamp: string,
): Promise<void> {
  fixtureDatasetIds.add(datasetId);
  await env.DB.prepare(
    `INSERT INTO dataset_versions (
      dataset_id,
      acadsem,
      state,
      source_timestamp,
      content_sha256,
      manifest_json,
      created_at,
      activated_at
    ) VALUES (?, 'AY2026-27-S1', ?, ?, ?, '{}', ?, ?)`,
  )
    .bind(
      datasetId,
      state,
      sourceTimestamp,
      `repository-sha-${datasetId}`,
      sourceTimestamp,
      state === "active" ? sourceTimestamp : null,
    )
    .run();
}

async function pointAt(datasetId: string | null): Promise<void> {
  await env.DB.prepare(
    "UPDATE app_state SET value = ? WHERE key = 'active_dataset_id'",
  )
    .bind(datasetId)
    .run();
}

async function insertCalendarDay(
  datasetId: string,
  date: string,
  weekday: string,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO calendar_days (
      dataset_id, date, weekday, teaching_week, period_type, coverage_status
    ) VALUES (?, ?, ?, 5, 'teaching', 'supported')`,
  )
    .bind(datasetId, date, weekday)
    .run();
}

afterEach(async () => {
  await pointAt(null);

  for (const datasetId of fixtureDatasetIds) {
    await env.DB.prepare("DELETE FROM dataset_versions WHERE dataset_id = ?")
      .bind(datasetId)
      .run();
  }

  fixtureDatasetIds.clear();
});

describe("active dataset repository", () => {
  it("follows app_state instead of selecting another dataset by state", async () => {
    await insertDataset(
      "repository-active-000-decoy",
      "active",
      "2026-09-09T10:00:00Z",
    );
    await insertDataset(
      "repository-active-zzz-pointer",
      "active",
      "2026-09-08T10:00:00Z",
    );
    await pointAt("repository-active-zzz-pointer");

    await expect(getActiveDataset(env.DB)).resolves.toEqual({
      datasetId: "repository-active-zzz-pointer",
      acadsem: "AY2026-27-S1",
      sourceTimestamp: "2026-09-08T10:00:00Z",
    });
  });

  it("fails closed when the active pointer is null", async () => {
    await pointAt(null);

    await expect(getActiveDataset(env.DB)).rejects.toMatchObject({
      status: 503,
      code: "DATASET_UNAVAILABLE",
      message: "No active room dataset is available",
    });
  });

  it.each(["candidate", "failed", "retained"] as const)(
    "fails closed when the pointer targets a %s dataset",
    async (state) => {
      const datasetId = `repository-pointer-${state}`;
      await insertDataset(datasetId, state, "2026-09-09T10:00:00Z");
      await pointAt(datasetId);

      await expect(getActiveDataset(env.DB)).rejects.toStrictEqual(
        new ApiError(
          503,
          "DATASET_UNAVAILABLE",
          "No active room dataset is available",
        ),
      );
    },
  );

  it("rejects malformed active dataset metadata", async () => {
    const datasetId = "repository-malformed-dataset";
    await insertDataset(datasetId, "active", "2026-09-09T10:00:00Z");
    await env.DB.prepare(
      "UPDATE dataset_versions SET source_timestamp = X'00' WHERE dataset_id = ?",
    )
      .bind(datasetId)
      .run();
    await pointAt(datasetId);

    await expect(getActiveDataset(env.DB)).rejects.toBeInstanceOf(z.ZodError);
  });
});

describe("dataset-scoped content repositories", () => {
  it("returns only the selected dataset's calendar day for a colliding date", async () => {
    const candidateId = "repository-calendar-000-candidate";
    const activeId = "repository-calendar-zzz-active";
    const date = "2026-09-09";
    await insertDataset(candidateId, "candidate", "2026-09-09T10:00:00Z");
    await insertCalendarDay(candidateId, date, "MON");
    await insertDataset(activeId, "active", "2026-09-08T10:00:00Z");
    await insertCalendarDay(activeId, date, "WED");
    await pointAt(activeId);

    const { calendarRow } = await getActiveDatasetWithCalendarRow(env.DB, date);
    expect(parseCalendarDay(calendarRow)).toEqual({
      date,
      weekday: "WED",
      teachingWeek: 5,
      periodType: "teaching",
      coverageStatus: "supported",
    });
  });

  it("rejects malformed calendar numeric data", async () => {
    const activeId = "repository-malformed-calendar";
    const date = "2026-09-10";
    await insertDataset(activeId, "active", "2026-09-08T10:00:00Z");
    await insertCalendarDay(activeId, date, "THU");
    await env.DB.prepare(
      `UPDATE calendar_days
       SET teaching_week = 'not-an-integer'
       WHERE dataset_id = ? AND date = ?`,
    )
      .bind(activeId, date)
      .run();

    await pointAt(activeId);

    const { calendarRow } = await getActiveDatasetWithCalendarRow(env.DB, date);
    expect(() => parseCalendarDay(calendarRow)).toThrow(z.ZodError);
  });
});
