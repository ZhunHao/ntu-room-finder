import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { getCalendarDay } from "../../src/worker/repositories/calendar";
import { getActiveDataset } from "../../src/worker/repositories/datasets";
import { listVenues } from "../../src/worker/repositories/venues";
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

async function insertVenue(
  datasetId: string,
  title: string,
  timetableCode: string | null,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO venues (
      dataset_id,
      venue_id,
      title,
      identifier,
      building_name,
      floor_name,
      lat,
      lng,
      venue_type,
      source_type_names,
      review_status
    ) VALUES (?, 'shared-room', ?, NULL, NULL, NULL, 1.3483, 103.6831,
      'tutorial_room', '[]', 'reviewed')`,
  )
    .bind(datasetId, title)
    .run();

  if (timetableCode !== null) {
    await insertVenueAlias(datasetId, timetableCode);
  }
}

async function insertVenueAlias(
  datasetId: string,
  timetableCode: string,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO venue_aliases (
        dataset_id, timetable_code, venue_id, match_method, confirmation_note
      ) VALUES (?, ?, 'shared-room', 'exact', 'repository fixture')`,
  )
    .bind(datasetId, timetableCode)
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
    await insertCalendarDay(candidateId, date, "Candidate Wednesday");
    await insertDataset(activeId, "active", "2026-09-08T10:00:00Z");
    await insertCalendarDay(activeId, date, "Wednesday");

    await expect(getCalendarDay(env.DB, activeId, date)).resolves.toEqual({
      date,
      weekday: "Wednesday",
      teachingWeek: 5,
      periodType: "teaching",
      coverageStatus: "supported",
    });
  });

  it("lists only venues and aliases from the selected dataset when IDs collide", async () => {
    const activeId = "repository-venues-active";
    const candidateId = "repository-venues-candidate";
    await insertDataset(activeId, "active", "2026-09-08T10:00:00Z");
    await insertDataset(candidateId, "candidate", "2026-09-09T10:00:00Z");
    await insertVenue(activeId, "Active Tutorial Room", "TR+ACTIVE");
    await insertVenue(candidateId, "Candidate Tutorial Room", "TR+CANDIDATE");

    await expect(listVenues(env.DB, activeId)).resolves.toEqual([
      {
        venueId: "shared-room",
        timetableCodes: ["TR+ACTIVE"],
        title: "Active Tutorial Room",
        buildingName: null,
        floorName: null,
        lat: 1.3483,
        lng: 103.6831,
        venueType: "tutorial_room",
      },
    ]);
  });

  it("omits active catalog venues without a timetable alias", async () => {
    const activeId = "repository-unaliased-active";
    await insertDataset(activeId, "active", "2026-09-08T10:00:00Z");
    await insertVenue(activeId, "Unmapped Tutorial Room", null);

    await expect(listVenues(env.DB, activeId)).resolves.toEqual([]);
  });

  it("returns one venue with sorted unique aliases", async () => {
    const activeId = "repository-alias-order-active";
    await insertDataset(activeId, "active", "2026-09-08T10:00:00Z");
    await insertVenue(activeId, "Mapped Tutorial Room", "TR+MIDDLE");
    await insertVenueAlias(activeId, "TR+ZULU");
    await insertVenueAlias(activeId, "TR+ALPHA");

    const venues = await listVenues(env.DB, activeId);

    expect(venues).toHaveLength(1);
    expect(venues[0]?.timetableCodes).toEqual([
      "TR+ALPHA",
      "TR+MIDDLE",
      "TR+ZULU",
    ]);
    expect(new Set(venues[0]?.timetableCodes).size).toBe(3);
  });

  it("rejects malformed calendar numeric data", async () => {
    const activeId = "repository-malformed-calendar";
    const date = "2026-09-10";
    await insertDataset(activeId, "active", "2026-09-08T10:00:00Z");
    await insertCalendarDay(activeId, date, "Thursday");
    await env.DB.prepare(
      `UPDATE calendar_days
       SET teaching_week = 'not-an-integer'
       WHERE dataset_id = ? AND date = ?`,
    )
      .bind(activeId, date)
      .run();

    await expect(getCalendarDay(env.DB, activeId, date)).rejects.toBeInstanceOf(
      z.ZodError,
    );
  });

  it("rejects venue types outside the public contract", async () => {
    const activeId = "repository-malformed-venue";
    await insertDataset(activeId, "active", "2026-09-08T10:00:00Z");
    await insertVenue(activeId, "Malformed Tutorial Room", "TR+MALFORMED");
    await env.DB.prepare(
      `UPDATE venues
       SET venue_type = 'room'
       WHERE dataset_id = ? AND venue_id = 'shared-room'`,
    )
      .bind(activeId)
      .run();

    await expect(listVenues(env.DB, activeId)).rejects.toBeInstanceOf(
      z.ZodError,
    );
  });
});
