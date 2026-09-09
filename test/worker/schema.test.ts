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

  it("rejects cross-dataset composite foreign keys", async () => {
    const venueDatasetId = "schema-fk-venue";
    const aliasDatasetId = "schema-fk-alias";

    await insertDataset(venueDatasetId);
    await insertDataset(aliasDatasetId);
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
      .bind(venueDatasetId)
      .run();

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
      await env.DB.prepare(
        "DELETE FROM dataset_versions WHERE dataset_id IN (?, ?)",
      )
        .bind(venueDatasetId, aliasDatasetId)
        .run();
    }
  });

  it("cascades dataset deletion through related content", async () => {
    const datasetId = "schema-cascade";

    await insertDataset(datasetId);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO calendar_days (
          dataset_id, date, weekday, teaching_week, period_type, coverage_status
        ) VALUES (?, '2026-09-09', 'Wednesday', 5, 'teaching', 'supported')`,
      ).bind(datasetId),
      env.DB.prepare(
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
      ).bind(datasetId),
      env.DB.prepare(
        `INSERT INTO venue_aliases (
          dataset_id, timetable_code, venue_id, match_method, confirmation_note
        ) VALUES (?, 'TR+1', 'venue-1', 'exact', 'fixture')`,
      ).bind(datasetId),
      env.DB.prepare(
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
      ).bind(datasetId),
      env.DB.prepare(
        `INSERT INTO occupancy_blocks (
          dataset_id,
          fingerprint,
          venue_id,
          day,
          start_minute,
          end_minute,
          week_mask
        ) VALUES (?, 'occupancy-1', 'venue-1', 'MON', 480, 540, 1)`,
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
