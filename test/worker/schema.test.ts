import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const contentTables = [
  "calendar_days",
  "class_meetings",
  "dataset_versions",
  "occupancy_blocks",
  "occupancy_sources",
  "venue_aliases",
  "venues",
] as const;

async function insertDataset(datasetId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO dataset_versions (
      dataset_id,
      acadsem,
      state,
      source_timestamp,
      content_sha256,
      manifest_json,
      created_at
    ) VALUES (?, 'AY2026-27-S1', 'candidate', '2026-09-09T00:00:00Z', ?, '{}', '2026-09-09T00:00:00Z')`,
  )
    .bind(datasetId, `sha-${datasetId}`)
    .run();
}

async function insertVenue(datasetId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO venues (
      dataset_id,
      venue_id,
      title,
      lat,
      lng,
      venue_type,
      source_type_names,
      review_status
    ) VALUES (?, 'venue-1', 'Venue 1', 1.3, 103.7, 'room', '[]', 'reviewed')`,
  )
    .bind(datasetId)
    .run();
}

async function insertClassMeeting(datasetId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO class_meetings (
      dataset_id,
      fingerprint,
      course_code,
      class_index,
      class_type,
      class_group,
      day,
      start_minute,
      end_minute,
      week_mask,
      timetable_code,
      original_remark
    ) VALUES (?, 'class-1', 'CZ1001', '10101', 'LEC', '1', 'MON', 480, 540, 1, 'TR+1', '')`,
  )
    .bind(datasetId)
    .run();
}

async function insertOccupancyBlock(datasetId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO occupancy_blocks (
      dataset_id,
      fingerprint,
      venue_id,
      day,
      start_minute,
      end_minute,
      week_mask
    ) VALUES (?, 'occupancy-1', 'venue-1', 'MON', 480, 540, 1)`,
  )
    .bind(datasetId)
    .run();
}

type SqlScalar = string | number;

async function insertCustomOccupancyBlock(
  datasetId: string,
  fingerprint: string,
  day: SqlScalar,
  startMinute: SqlScalar,
  endMinute: SqlScalar,
  weekMask: SqlScalar,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO occupancy_blocks (
      dataset_id, fingerprint, venue_id, day, start_minute, end_minute, week_mask
    ) VALUES (?, ?, 'venue-1', ?, ?, ?, ?)`,
  )
    .bind(datasetId, fingerprint, day, startMinute, endMinute, weekMask)
    .run();
}

async function deleteDatasets(...datasetIds: string[]): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM dataset_versions
     WHERE dataset_id IN (${datasetIds.map(() => "?").join(", ")})`,
  )
    .bind(...datasetIds)
    .run();
}

describe("versioned D1 schema", () => {
  it("seeds the active dataset state", async () => {
    const { results } = await env.DB.prepare(
      "SELECT key, value FROM app_state",
    ).all<{ key: string; value: string | null }>();

    expect(results).toEqual([{ key: "active_dataset_id", value: null }]);
  });

  it("creates the required content tables and named indexes", async () => {
    const tableRows = await env.DB.prepare(
      `SELECT name
       FROM sqlite_master
       WHERE type = 'table'
         AND name IN (${contentTables.map(() => "?").join(", ")})
       ORDER BY name`,
    )
      .bind(...contentTables)
      .all<{ name: string }>();
    const indexRows = await env.DB.prepare(
      `SELECT name
       FROM sqlite_master
       WHERE type = 'index'
         AND name IN (
           'idx_calendar_date',
           'idx_occupancy_lookup',
           'idx_occupancy_source_class',
           'idx_venue_alias',
           'idx_venue_alias_venue'
         )
       ORDER BY name`,
    ).all<{ name: string }>();

    expect(tableRows.results.map(({ name }) => name)).toEqual(contentTables);
    expect(indexRows.results.map(({ name }) => name)).toEqual([
      "idx_calendar_date",
      "idx_occupancy_lookup",
      "idx_occupancy_source_class",
      "idx_venue_alias",
      "idx_venue_alias_venue",
    ]);
  });

  it("stores a database-backed publication attempt owner", async () => {
    const { results } = await env.DB.prepare(
      "PRAGMA table_info(dataset_versions)",
    ).all<{ name: string; notnull: number }>();

    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "publication_attempt_id",
          notnull: 0,
        }),
      ]),
    );
  });

  it("rejects invalid singleton keys", async () => {
    await expect(
      env.DB.prepare("INSERT INTO app_state (key, value) VALUES (?, NULL)")
        .bind("not-the-active-pointer")
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);
  });

  it("rejects invalid dataset states", async () => {
    await expect(
      env.DB.prepare(
        `INSERT INTO dataset_versions (
          dataset_id,
          acadsem,
          state,
          source_timestamp,
          content_sha256,
          manifest_json,
          created_at
        ) VALUES (?, 'AY2026-27-S1', 'unknown', '2026-09-09T00:00:00Z', ?, '{}', '2026-09-09T00:00:00Z')`,
      )
        .bind("schema-invalid-state", "sha-schema-invalid-state")
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);
  });

  it("rejects invalid calendar coverage statuses", async () => {
    const datasetId = "schema-invalid-coverage";

    try {
      await insertDataset(datasetId);
      await expect(
        env.DB.prepare(
          `INSERT INTO calendar_days (
            dataset_id, date, weekday, teaching_week, period_type, coverage_status
          ) VALUES (?, '2026-09-09', 'Wednesday', 5, 'teaching', 'partial')`,
        )
          .bind(datasetId)
          .run(),
      ).rejects.toThrow(/CHECK constraint failed/);
    } finally {
      await deleteDatasets(datasetId);
    }
  });

  it("rejects cross-dataset composite foreign keys", async () => {
    const venueDatasetId = "schema-fk-venue";
    const aliasDatasetId = "schema-fk-alias";

    await insertDataset(venueDatasetId);
    await insertDataset(aliasDatasetId);
    await insertVenue(venueDatasetId);

    try {
      await expect(
        env.DB.prepare(
          `INSERT INTO venue_aliases (
            dataset_id,
            timetable_code,
            venue_id,
            match_method,
            confirmation_note
          ) VALUES (?, 'TR+1', 'venue-1', 'exact', 'fixture')`,
        )
          .bind(aliasDatasetId)
          .run(),
      ).rejects.toThrow(/FOREIGN KEY constraint failed/);
    } finally {
      await deleteDatasets(venueDatasetId, aliasDatasetId);
    }
  });

  it("rejects occupancy blocks scoped to another dataset's venue", async () => {
    const venueDatasetId = "schema-block-venue";
    const blockDatasetId = "schema-block-owner";

    try {
      await insertDataset(venueDatasetId);
      await insertDataset(blockDatasetId);
      await insertVenue(venueDatasetId);

      await expect(insertOccupancyBlock(blockDatasetId)).rejects.toThrow(
        /FOREIGN KEY constraint failed/,
      );
    } finally {
      await deleteDatasets(venueDatasetId, blockDatasetId);
    }
  });

  it.each([
    ["noncanonical day", "SUN", 480, 540, 1],
    ["text day", "not-a-day", 480, 540, 1],
    ["text start", "MON", "not-a-minute", 540, 1],
    ["real start", "MON", 480.5, 540, 1],
    ["negative start", "MON", -1, 540, 1],
    ["start at day end", "MON", 1440, 1440, 1],
    ["text end", "MON", 480, "not-a-minute", 1],
    ["real end", "MON", 480, 540.5, 1],
    ["zero end", "MON", 0, 0, 1],
    ["end after day", "MON", 480, 1441, 1],
    ["equal minutes", "MON", 540, 540, 1],
    ["reversed minutes", "MON", 600, 540, 1],
    ["text week mask", "MON", 480, 540, "not-a-mask"],
    ["real week mask", "MON", 480, 540, 1.5],
    ["zero week mask", "MON", 480, 540, 0],
    ["out-of-range week mask", "MON", 480, 540, 8192],
  ])(
    "rejects occupancy blocks with %s",
    async (caseName, day, startMinute, endMinute, weekMask) => {
      const datasetId = `schema-invalid-block-${caseName.replaceAll(" ", "-")}`;
      try {
        await insertDataset(datasetId);
        await insertVenue(datasetId);

        await expect(
          insertCustomOccupancyBlock(
            datasetId,
            "invalid-block",
            day,
            startMinute,
            endMinute,
            weekMask,
          ),
        ).rejects.toThrow(/CHECK constraint failed/);
      } finally {
        await deleteDatasets(datasetId);
      }
    },
  );

  it("rejects occupancy sources scoped to another dataset's block", async () => {
    const blockDatasetId = "schema-source-block";
    const sourceDatasetId = "schema-source-block-owner";

    try {
      await insertDataset(blockDatasetId);
      await insertDataset(sourceDatasetId);
      await insertVenue(blockDatasetId);
      await insertOccupancyBlock(blockDatasetId);
      await insertClassMeeting(sourceDatasetId);

      await expect(
        env.DB.prepare(
          `INSERT INTO occupancy_sources (
            dataset_id, occupancy_fingerprint, class_fingerprint
          ) VALUES (?, 'occupancy-1', 'class-1')`,
        )
          .bind(sourceDatasetId)
          .run(),
      ).rejects.toThrow(/FOREIGN KEY constraint failed/);
    } finally {
      await deleteDatasets(blockDatasetId, sourceDatasetId);
    }
  });

  it("rejects occupancy sources scoped to another dataset's class", async () => {
    const classDatasetId = "schema-source-class";
    const sourceDatasetId = "schema-source-class-owner";

    try {
      await insertDataset(classDatasetId);
      await insertDataset(sourceDatasetId);
      await insertClassMeeting(classDatasetId);
      await insertVenue(sourceDatasetId);
      await insertOccupancyBlock(sourceDatasetId);

      await expect(
        env.DB.prepare(
          `INSERT INTO occupancy_sources (
            dataset_id, occupancy_fingerprint, class_fingerprint
          ) VALUES (?, 'occupancy-1', 'class-1')`,
        )
          .bind(sourceDatasetId)
          .run(),
      ).rejects.toThrow(/FOREIGN KEY constraint failed/);
    } finally {
      await deleteDatasets(classDatasetId, sourceDatasetId);
    }
  });

  it("cascades dataset deletion through related content", async () => {
    const datasetId = "schema-cascade";

    await insertDataset(datasetId);
    await insertVenue(datasetId);
    await insertClassMeeting(datasetId);
    await insertOccupancyBlock(datasetId);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO calendar_days (
          dataset_id, date, weekday, teaching_week, period_type, coverage_status
        ) VALUES (?, '2026-09-09', 'Wednesday', 5, 'teaching', 'supported')`,
      ).bind(datasetId),
      env.DB.prepare(
        `INSERT INTO venue_aliases (
          dataset_id, timetable_code, venue_id, match_method, confirmation_note
        ) VALUES (?, 'TR+1', 'venue-1', 'exact', 'fixture')`,
      ).bind(datasetId),
      env.DB.prepare(
        `INSERT INTO occupancy_sources (
          dataset_id, occupancy_fingerprint, class_fingerprint
        ) VALUES (?, 'occupancy-1', 'class-1')`,
      ).bind(datasetId),
    ]);

    await env.DB.prepare("DELETE FROM dataset_versions WHERE dataset_id = ?")
      .bind(datasetId)
      .run();

    const counts = await env.DB.batch(
      contentTables.map((table) =>
        env.DB.prepare(
          `SELECT COUNT(*) AS count FROM ${table} WHERE dataset_id = ?`,
        ).bind(datasetId),
      ),
    );
    const foreignKeyViolations = await env.DB.prepare(
      "PRAGMA foreign_key_check",
    ).all();

    expect(
      counts.map(({ results }) => (results[0] as { count: number }).count),
    ).toEqual(contentTables.map(() => 0));
    expect(foreignKeyViolations.results).toEqual([]);
  });
});
