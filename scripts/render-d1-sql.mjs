#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CONTENT_FILES = Object.freeze([
  "calendar_days.jsonl",
  "class_meetings.jsonl",
  "occupancy_blocks.jsonl",
  "occupancy_sources.jsonl",
  "venue_aliases.jsonl",
  "venues.jsonl",
]);

const DATASET_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const WEEKDAYS = new Set(["MON", "TUE", "WED", "THU", "FRI", "SAT"]);
const CALENDAR_WEEKDAYS = new Set([...WEEKDAYS, "SUN"]);
const VENUE_TYPES = new Set([
  "lecture_theatre",
  "seminar_room",
  "tutorial_room",
]);
const MAX_INSERT_ROWS = 500;
const MAX_SQL_BYTES = 100_000;
const PUBLICATION_ATTEMPT_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

const TABLES = [
  {
    filename: "calendar_days.jsonl",
    key: "calendar_days",
    slug: "calendar-days",
    table: "calendar_days",
    columns: [
      "dataset_id",
      "date",
      "weekday",
      "teaching_week",
      "period_type",
      "coverage_status",
    ],
    values: (row) => [
      row.date,
      row.weekday,
      row.teaching_week,
      row.period_type,
      row.coverage_status,
    ],
  },
  {
    filename: "venues.jsonl",
    key: "venues",
    slug: "venues",
    table: "venues",
    columns: [
      "dataset_id",
      "venue_id",
      "title",
      "identifier",
      "building_name",
      "floor_name",
      "lat",
      "lng",
      "venue_type",
      "source_type_names",
      "description",
      "review_status",
      "review_notes",
    ],
    values: (row) => [
      row.venue_id,
      row.title,
      row.identifier,
      row.building_name,
      row.floor_name,
      row.lat,
      row.lng,
      row.venue_type,
      row.source_type_names,
      row.description,
      row.review_status,
      row.review_notes,
    ],
  },
  {
    filename: "venue_aliases.jsonl",
    key: "venue_aliases",
    slug: "venue-aliases",
    table: "venue_aliases",
    columns: [
      "dataset_id",
      "timetable_code",
      "venue_id",
      "match_method",
      "confirmation_note",
    ],
    values: (row) => [
      row.timetable_code,
      row.venue_id,
      row.match_method,
      row.confirmation_note,
    ],
  },
  {
    filename: "class_meetings.jsonl",
    key: "class_meetings",
    slug: "class-meetings",
    table: "class_meetings",
    columns: [
      "dataset_id",
      "fingerprint",
      "course_code",
      "class_index",
      "class_type",
      "class_group",
      "day",
      "start_minute",
      "end_minute",
      "week_mask",
      "timetable_code",
      "original_remark",
      "warning",
    ],
    values: (row) => [
      row.fingerprint,
      row.course_code,
      row.class_index,
      row.class_type,
      row.class_group,
      row.day,
      row.start_minute,
      row.end_minute,
      row.week_mask,
      row.timetable_code,
      row.original_remark,
      row.warning,
    ],
  },
  {
    filename: "occupancy_blocks.jsonl",
    key: "occupancy_blocks",
    slug: "occupancy-blocks",
    table: "occupancy_blocks",
    columns: [
      "dataset_id",
      "fingerprint",
      "venue_id",
      "day",
      "start_minute",
      "end_minute",
      "week_mask",
    ],
    values: (row) => [
      row.fingerprint,
      row.venue_id,
      row.day,
      row.start_minute,
      row.end_minute,
      row.week_mask,
    ],
  },
  {
    filename: "occupancy_sources.jsonl",
    key: "occupancy_sources",
    slug: "occupancy-sources",
    table: "occupancy_sources",
    columns: ["dataset_id", "occupancy_fingerprint", "class_fingerprint"],
    values: (row) => [row.occupancy_fingerprint, row.class_fingerprint],
  },
];

function fail(message) {
  throw new Error(`Invalid ingestion bundle: ${message}`);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredString(row, key, location, allowEmpty = false) {
  const value = row[key];
  if (typeof value !== "string" || value.includes("\0")) {
    fail(`${location}.${key} must be a string without NUL bytes`);
  }
  if (!allowEmpty && value.length === 0) {
    fail(`${location}.${key} must not be empty`);
  }
  return value;
}

function optionalString(row, key, location) {
  const value = row[key];
  if (value === null) return null;
  return requiredString(row, key, location, true);
}

function integer(row, key, location, minimum, maximum) {
  const value = row[key];
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    fail(`${location}.${key} must be an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

function finiteNumber(row, key, location, minimum, maximum) {
  const value = row[key];
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < minimum ||
    value > maximum
  ) {
    fail(
      `${location}.${key} must be a finite number from ${minimum} to ${maximum}`,
    );
  }
  return value;
}

function canonicalDate(value, location) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    fail(`${location}.date must use YYYY-MM-DD`);
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (
    Number.isNaN(date.valueOf()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    fail(`${location}.date is not a real calendar date`);
  }
  return date;
}

function expectedWeekday(date) {
  return ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"][date.getUTCDay()];
}

function validateRows(rowsByKey) {
  const calendar = rowsByKey.calendar_days;
  const venues = rowsByKey.venues;
  const aliases = rowsByKey.venue_aliases;
  const classes = rowsByKey.class_meetings;
  const blocks = rowsByKey.occupancy_blocks;
  const sources = rowsByKey.occupancy_sources;

  if (calendar.length === 0) fail("calendar_days must not be empty");
  if (venues.length === 0) fail("venues must not be empty");
  if (blocks.length === 0) fail("occupancy_blocks must not be empty");

  const dates = new Set();
  let previousDate = "";
  let supportedDays = 0;
  calendar.forEach((row, index) => {
    const location = `calendar_days.jsonl:${index + 1}`;
    const dateString = requiredString(row, "date", location);
    const date = canonicalDate(dateString, location);
    const weekday = requiredString(row, "weekday", location);
    if (!CALENDAR_WEEKDAYS.has(weekday) || weekday !== expectedWeekday(date)) {
      fail(`${location}.weekday is invalid for ${dateString}`);
    }
    const periodType = requiredString(row, "period_type", location);
    const coverage = requiredString(row, "coverage_status", location);
    if (coverage !== "supported" && coverage !== "unsupported") {
      fail(`${location}.coverage_status is invalid`);
    }
    if (coverage === "supported") {
      integer(row, "teaching_week", location, 1, 13);
      if (periodType !== "teaching") {
        fail(`${location} supported days must have period_type teaching`);
      }
      supportedDays += 1;
    } else if (row.teaching_week !== null) {
      fail(`${location} unsupported days must have a null teaching_week`);
    }
    if (dates.has(dateString))
      fail(`${location} duplicates date ${dateString}`);
    if (previousDate && dateString < previousDate) {
      fail(`${location} is not sorted by date`);
    }
    dates.add(dateString);
    previousDate = dateString;
  });
  if (supportedDays === 0) fail("calendar_days has no supported day");

  const venueIds = new Set();
  venues.forEach((row, index) => {
    const location = `venues.jsonl:${index + 1}`;
    const venueId = requiredString(row, "venue_id", location);
    requiredString(row, "title", location);
    optionalString(row, "identifier", location);
    optionalString(row, "building_name", location);
    optionalString(row, "floor_name", location);
    finiteNumber(row, "lat", location, -90, 90);
    finiteNumber(row, "lng", location, -180, 180);
    const venueType = requiredString(row, "venue_type", location);
    if (!VENUE_TYPES.has(venueType)) fail(`${location}.venue_type is invalid`);
    requiredString(row, "source_type_names", location);
    optionalString(row, "description", location);
    requiredString(row, "review_status", location);
    optionalString(row, "review_notes", location);
    if (venueIds.has(venueId))
      fail(`${location} duplicates venue_id ${venueId}`);
    venueIds.add(venueId);
  });

  const aliasByCode = new Map();
  aliases.forEach((row, index) => {
    const location = `venue_aliases.jsonl:${index + 1}`;
    const code = requiredString(row, "timetable_code", location);
    const venueId = requiredString(row, "venue_id", location);
    requiredString(row, "match_method", location);
    requiredString(row, "confirmation_note", location, true);
    if (aliasByCode.has(code))
      fail(`${location} duplicates timetable_code ${code}`);
    aliasByCode.set(code, venueId);
  });

  const classByFingerprint = new Map();
  classes.forEach((row, index) => {
    const location = `class_meetings.jsonl:${index + 1}`;
    const fingerprint = requiredString(row, "fingerprint", location);
    const courseCode = requiredString(row, "course_code", location);
    const classIndex = requiredString(row, "class_index", location);
    const classType = requiredString(row, "class_type", location);
    const classGroup = requiredString(row, "class_group", location);
    const day = requiredString(row, "day", location);
    if (!WEEKDAYS.has(day)) fail(`${location}.day is invalid`);
    const start = integer(row, "start_minute", location, 0, 1439);
    const end = integer(row, "end_minute", location, 1, 1440);
    if (start >= end) fail(`${location} has an invalid time interval`);
    const timetableCode = requiredString(row, "timetable_code", location);
    requiredString(row, "original_remark", location, true);
    const weekMask = integer(row, "week_mask", location, 1, 8191);
    optionalString(row, "warning", location);
    const expected = [
      courseCode,
      classIndex,
      classType,
      classGroup,
      day,
      start,
      end,
      timetableCode,
      weekMask,
    ].join("|");
    if (fingerprint !== expected)
      fail(`${location} has an invalid canonical fingerprint`);
    if (classByFingerprint.has(fingerprint)) {
      fail(`${location} duplicates fingerprint ${fingerprint}`);
    }
    classByFingerprint.set(fingerprint, row);
  });

  const blockByFingerprint = new Map();
  blocks.forEach((row, index) => {
    const location = `occupancy_blocks.jsonl:${index + 1}`;
    const fingerprint = requiredString(row, "fingerprint", location);
    const venueId = requiredString(row, "venue_id", location);
    if (!venueIds.has(venueId))
      fail(`${location} has an invalid venue reference`);
    const day = requiredString(row, "day", location);
    if (!WEEKDAYS.has(day)) fail(`${location}.day is invalid`);
    const start = integer(row, "start_minute", location, 0, 1439);
    const end = integer(row, "end_minute", location, 1, 1440);
    if (start >= end) fail(`${location} has an invalid time interval`);
    const weekMask = integer(row, "week_mask", location, 1, 8191);
    const expected = [venueId, day, start, end, weekMask].join("|");
    if (fingerprint !== expected)
      fail(`${location} has an invalid canonical fingerprint`);
    if (blockByFingerprint.has(fingerprint)) {
      fail(`${location} duplicates fingerprint ${fingerprint}`);
    }
    blockByFingerprint.set(fingerprint, row);
  });

  const sourceKeys = new Set();
  const blocksWithSources = new Set();
  sources.forEach((row, index) => {
    const location = `occupancy_sources.jsonl:${index + 1}`;
    const occupancyFingerprint = requiredString(
      row,
      "occupancy_fingerprint",
      location,
    );
    const classFingerprint = requiredString(row, "class_fingerprint", location);
    const block = blockByFingerprint.get(occupancyFingerprint);
    const meeting = classByFingerprint.get(classFingerprint);
    if (!block) fail(`${location} has an invalid occupancy reference`);
    if (!meeting) fail(`${location} has an invalid class reference`);
    if (
      meeting.day !== block.day ||
      meeting.start_minute !== block.start_minute ||
      meeting.end_minute !== block.end_minute ||
      meeting.week_mask !== block.week_mask
    ) {
      fail(`${location} has invalid alias or schedule provenance`);
    }
    const key = `${occupancyFingerprint}\0${classFingerprint}`;
    if (sourceKeys.has(key)) fail(`${location} duplicates an occupancy source`);
    sourceKeys.add(key);
    blocksWithSources.add(occupancyFingerprint);
  });
  for (const fingerprint of blockByFingerprint.keys()) {
    if (!blocksWithSources.has(fingerprint)) {
      fail(`occupancy block ${fingerprint} has no source`);
    }
  }
}

function sqlString(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function sqlValue(value) {
  if (value === null) return "NULL";
  if (typeof value === "string") return sqlString(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  fail(`cannot render SQL scalar ${String(value)}`);
}

function normalizeAcadsem(acadsem) {
  return (
    acadsem.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "unknown"
  );
}

function attemptCondition(publicationAttemptId) {
  return publicationAttemptId === null
    ? "publication_attempt_id IS NULL"
    : `publication_attempt_id = ${sqlString(publicationAttemptId)}`;
}

function assertSqlStatementSize(filename, description, sql) {
  const bytes = Buffer.byteLength(sql, "utf8");
  if (bytes >= MAX_SQL_BYTES) {
    fail(
      `${filename} ${description} renders to ${bytes} bytes; D1 statements must be less than ${MAX_SQL_BYTES} bytes`,
    );
  }
}

function renderInsert(table, tuples, suffix) {
  return `INSERT INTO ${table.table} (${table.columns.join(", ")})\nSELECT * FROM (VALUES\n${tuples.join(",\n")}${suffix}`;
}

function renderInsertChunks(
  table,
  rows,
  datasetId,
  contentSha256,
  publicationAttemptId,
) {
  const prefix = `INSERT INTO ${table.table} (${table.columns.join(", ")})\nSELECT * FROM (VALUES\n`;
  const suffix = `\n)\nWHERE EXISTS (\n  SELECT 1 FROM dataset_versions\n  WHERE dataset_id = ${sqlString(datasetId)}\n    AND content_sha256 = ${sqlString(contentSha256)}\n    AND state = 'candidate'\n    AND ${attemptCondition(publicationAttemptId)}\n);\n`;
  const baseBytes = Buffer.byteLength(prefix + suffix, "utf8");
  const chunks = [];
  let tuples = [];
  let statementBytes = baseBytes;

  rows.forEach((row, index) => {
    const tuple = `  (${[datasetId, ...table.values(row)]
      .map(sqlValue)
      .join(", ")})`;
    const tupleBytes = Buffer.byteLength(tuple, "utf8");
    const singleRowBytes = baseBytes + tupleBytes;
    if (singleRowBytes >= MAX_SQL_BYTES) {
      fail(
        `${table.table} row ${index + 1} renders to ${singleRowBytes} bytes; D1 statements must be less than ${MAX_SQL_BYTES} bytes`,
      );
    }
    const delimiterBytes = tuples.length === 0 ? 0 : 2;
    if (
      tuples.length >= MAX_INSERT_ROWS ||
      statementBytes + delimiterBytes + tupleBytes >= MAX_SQL_BYTES
    ) {
      chunks.push(renderInsert(table, tuples, suffix));
      tuples = [];
      statementBytes = baseBytes;
    }
    statementBytes += (tuples.length === 0 ? 0 : 2) + tupleBytes;
    tuples.push(tuple);
  });
  if (tuples.length > 0) {
    chunks.push(renderInsert(table, tuples, suffix));
  }
  return chunks;
}

function buildValidationSql(datasetId, hash, counts) {
  const id = sqlString(datasetId);
  const sha = sqlString(hash);
  return `-- Read-only publication gate. A single result row is parsed by publish-dataset.mjs.\nSELECT\n  (SELECT COUNT(*) FROM dataset_versions WHERE dataset_id = ${id}) AS dataset_row_count,\n  (SELECT COUNT(*) FROM dataset_versions\n    WHERE dataset_id = ${id} AND state = 'candidate'\n      AND content_sha256 = ${sha}) AS candidate_match_count,\n  ${counts.calendar_days} AS expected_calendar_days,\n  (SELECT COUNT(*) FROM calendar_days WHERE dataset_id = ${id}) AS calendar_days_count,\n  ${counts.venues} AS expected_venues,\n  (SELECT COUNT(*) FROM venues WHERE dataset_id = ${id}) AS venues_count,\n  ${counts.venue_aliases} AS expected_venue_aliases,\n  (SELECT COUNT(*) FROM venue_aliases WHERE dataset_id = ${id}) AS venue_aliases_count,\n  ${counts.class_meetings} AS expected_class_meetings,\n  (SELECT COUNT(*) FROM class_meetings WHERE dataset_id = ${id}) AS class_meetings_count,\n  ${counts.occupancy_blocks} AS expected_occupancy_blocks,\n  (SELECT COUNT(*) FROM occupancy_blocks WHERE dataset_id = ${id}) AS occupancy_blocks_count,\n  ${counts.occupancy_sources} AS expected_occupancy_sources,\n  (SELECT COUNT(*) FROM occupancy_sources WHERE dataset_id = ${id}) AS occupancy_sources_count,\n  (SELECT COUNT(*) FROM pragma_foreign_key_check) AS foreign_key_violations,\n  (SELECT COUNT(*) FROM calendar_days\n    WHERE dataset_id = ${id} AND (\n      weekday NOT IN ('MON','TUE','WED','THU','FRI','SAT','SUN')\n      OR weekday <> CASE strftime('%w', date)\n        WHEN '0' THEN 'SUN' WHEN '1' THEN 'MON' WHEN '2' THEN 'TUE'\n        WHEN '3' THEN 'WED' WHEN '4' THEN 'THU' WHEN '5' THEN 'FRI'\n        WHEN '6' THEN 'SAT' ELSE '' END\n      OR coverage_status NOT IN ('supported','unsupported')\n      OR (coverage_status = 'supported' AND\n        (typeof(teaching_week) <> 'integer' OR teaching_week NOT BETWEEN 1 AND 13 OR period_type <> 'teaching'))\n      OR (coverage_status = 'unsupported' AND teaching_week IS NOT NULL)\n      OR period_type = ''\n    )) AS calendar_integrity_violations,\n  (SELECT COUNT(*) FROM venues\n    WHERE dataset_id = ${id} AND (\n      venue_id = '' OR title = '' OR venue_type NOT IN\n        ('lecture_theatre','seminar_room','tutorial_room')\n      OR source_type_names = '' OR review_status = ''\n      OR typeof(lat) NOT IN ('real','integer') OR lat NOT BETWEEN -90 AND 90\n      OR typeof(lng) NOT IN ('real','integer') OR lng NOT BETWEEN -180 AND 180\n    )) AS venue_integrity_violations,\n  (SELECT COUNT(*) FROM venue_aliases AS a\n    LEFT JOIN venues AS v ON v.dataset_id = a.dataset_id AND v.venue_id = a.venue_id\n    WHERE a.dataset_id = ${id} AND (a.timetable_code = '' OR a.match_method = '' OR v.venue_id IS NULL)\n  ) AS alias_integrity_violations,\n  (SELECT COUNT(*) FROM class_meetings AS c\n    WHERE c.dataset_id = ${id} AND (\n      c.course_code = '' OR c.class_index = '' OR c.class_type = '' OR c.class_group = ''\n      OR c.day NOT IN ('MON','TUE','WED','THU','FRI','SAT')\n      OR typeof(c.start_minute) <> 'integer' OR c.start_minute NOT BETWEEN 0 AND 1439\n      OR typeof(c.end_minute) <> 'integer' OR c.end_minute NOT BETWEEN 1 AND 1440\n      OR c.start_minute >= c.end_minute OR typeof(c.week_mask) <> 'integer'\n      OR c.week_mask NOT BETWEEN 1 AND 8191 OR c.timetable_code = ''\n      OR c.fingerprint <> c.course_code || '|' || c.class_index || '|' ||\n        c.class_type || '|' || c.class_group || '|' || c.day || '|' ||\n        CAST(c.start_minute AS TEXT) || '|' || CAST(c.end_minute AS TEXT) || '|' ||\n        c.timetable_code || '|' || CAST(c.week_mask AS TEXT)\n    )) AS class_integrity_violations,\n  (SELECT COUNT(*) FROM occupancy_blocks AS b\n    LEFT JOIN venues AS v ON v.dataset_id = b.dataset_id AND v.venue_id = b.venue_id\n    WHERE b.dataset_id = ${id} AND (\n      v.venue_id IS NULL OR b.day NOT IN ('MON','TUE','WED','THU','FRI','SAT')\n      OR typeof(b.start_minute) <> 'integer' OR b.start_minute NOT BETWEEN 0 AND 1439\n      OR typeof(b.end_minute) <> 'integer' OR b.end_minute NOT BETWEEN 1 AND 1440\n      OR b.start_minute >= b.end_minute OR typeof(b.week_mask) <> 'integer'\n      OR b.week_mask NOT BETWEEN 1 AND 8191\n      OR b.fingerprint <> b.venue_id || '|' || b.day || '|' ||\n        CAST(b.start_minute AS TEXT) || '|' || CAST(b.end_minute AS TEXT) || '|' ||\n        CAST(b.week_mask AS TEXT)\n    )) AS occupancy_integrity_violations,\n  (SELECT COUNT(*) FROM occupancy_sources AS s\n    LEFT JOIN occupancy_blocks AS b\n      ON b.dataset_id = s.dataset_id AND b.fingerprint = s.occupancy_fingerprint\n    LEFT JOIN class_meetings AS c\n      ON c.dataset_id = s.dataset_id AND c.fingerprint = s.class_fingerprint\n    LEFT JOIN venue_aliases AS a\n      ON a.dataset_id = c.dataset_id AND a.timetable_code = c.timetable_code\n    WHERE s.dataset_id = ${id} AND (\n      b.fingerprint IS NULL OR c.fingerprint IS NULL OR a.venue_id IS NULL\n      OR a.venue_id <> b.venue_id OR c.day <> b.day\n      OR c.start_minute <> b.start_minute OR c.end_minute <> b.end_minute\n      OR c.week_mask <> b.week_mask\n      OR c.fingerprint <> c.course_code || '|' || c.class_index || '|' ||\n        c.class_type || '|' || c.class_group || '|' || c.day || '|' ||\n        CAST(c.start_minute AS TEXT) || '|' || CAST(c.end_minute AS TEXT) || '|' ||\n        c.timetable_code || '|' || CAST(c.week_mask AS TEXT)\n      OR b.fingerprint <> b.venue_id || '|' || b.day || '|' ||\n        CAST(b.start_minute AS TEXT) || '|' || CAST(b.end_minute AS TEXT) || '|' ||\n        CAST(b.week_mask AS TEXT)\n    )) AS source_integrity_violations,\n  (SELECT COUNT(*) FROM occupancy_blocks AS b\n    WHERE b.dataset_id = ${id} AND NOT EXISTS (\n      SELECT 1 FROM occupancy_sources AS s\n      WHERE s.dataset_id = b.dataset_id AND s.occupancy_fingerprint = b.fingerprint\n    )) AS sourceless_blocks;\n`;
}

function buildActivationGuard(id, sha, counts) {
  const countChecks = TABLES.map(
    (table) =>
      `(SELECT COUNT(*) FROM ${table.table} WHERE dataset_id = ${id}) = ${counts[table.key]}`,
  );
  return `(SELECT COUNT(*) FROM dataset_versions
    WHERE dataset_id = ${id} AND state = 'candidate'
      AND content_sha256 = ${sha}) = 1
  AND ${countChecks.join("\n  AND ")}
  AND NOT EXISTS (SELECT 1 FROM pragma_foreign_key_check)
  AND NOT EXISTS (
    SELECT 1 FROM calendar_days
    WHERE dataset_id = ${id} AND (
      weekday NOT IN ('MON','TUE','WED','THU','FRI','SAT','SUN')
      OR weekday <> CASE strftime('%w', date)
        WHEN '0' THEN 'SUN' WHEN '1' THEN 'MON' WHEN '2' THEN 'TUE'
        WHEN '3' THEN 'WED' WHEN '4' THEN 'THU' WHEN '5' THEN 'FRI'
        WHEN '6' THEN 'SAT' ELSE '' END
      OR coverage_status NOT IN ('supported','unsupported')
      OR (coverage_status = 'supported' AND
        (typeof(teaching_week) <> 'integer' OR teaching_week NOT BETWEEN 1 AND 13 OR period_type <> 'teaching'))
      OR (coverage_status = 'unsupported' AND teaching_week IS NOT NULL)
      OR period_type = ''
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM venues
    WHERE dataset_id = ${id} AND (
      venue_id = '' OR title = '' OR venue_type NOT IN
        ('lecture_theatre','seminar_room','tutorial_room')
      OR source_type_names = '' OR review_status = ''
      OR typeof(lat) NOT IN ('real','integer') OR lat NOT BETWEEN -90 AND 90
      OR typeof(lng) NOT IN ('real','integer') OR lng NOT BETWEEN -180 AND 180
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM venue_aliases AS a
    LEFT JOIN venues AS v
      ON v.dataset_id = a.dataset_id AND v.venue_id = a.venue_id
    WHERE a.dataset_id = ${id}
      AND (a.timetable_code = '' OR a.match_method = '' OR v.venue_id IS NULL)
  )
  AND NOT EXISTS (
    SELECT 1 FROM class_meetings AS c
    WHERE c.dataset_id = ${id} AND (
      c.course_code = '' OR c.class_index = '' OR c.class_type = '' OR c.class_group = ''
      OR c.day NOT IN ('MON','TUE','WED','THU','FRI','SAT')
      OR typeof(c.start_minute) <> 'integer' OR c.start_minute NOT BETWEEN 0 AND 1439
      OR typeof(c.end_minute) <> 'integer' OR c.end_minute NOT BETWEEN 1 AND 1440
      OR c.start_minute >= c.end_minute OR typeof(c.week_mask) <> 'integer'
      OR c.week_mask NOT BETWEEN 1 AND 8191 OR c.timetable_code = ''
      OR c.fingerprint <> c.course_code || '|' || c.class_index || '|' ||
        c.class_type || '|' || c.class_group || '|' || c.day || '|' ||
        CAST(c.start_minute AS TEXT) || '|' || CAST(c.end_minute AS TEXT) || '|' ||
        c.timetable_code || '|' || CAST(c.week_mask AS TEXT)
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM occupancy_blocks AS b
    LEFT JOIN venues AS v
      ON v.dataset_id = b.dataset_id AND v.venue_id = b.venue_id
    WHERE b.dataset_id = ${id} AND (
      v.venue_id IS NULL OR b.day NOT IN ('MON','TUE','WED','THU','FRI','SAT')
      OR typeof(b.start_minute) <> 'integer' OR b.start_minute NOT BETWEEN 0 AND 1439
      OR typeof(b.end_minute) <> 'integer' OR b.end_minute NOT BETWEEN 1 AND 1440
      OR b.start_minute >= b.end_minute OR typeof(b.week_mask) <> 'integer'
      OR b.week_mask NOT BETWEEN 1 AND 8191
      OR b.fingerprint <> b.venue_id || '|' || b.day || '|' ||
        CAST(b.start_minute AS TEXT) || '|' || CAST(b.end_minute AS TEXT) || '|' ||
        CAST(b.week_mask AS TEXT)
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM occupancy_sources AS s
    LEFT JOIN occupancy_blocks AS b
      ON b.dataset_id = s.dataset_id AND b.fingerprint = s.occupancy_fingerprint
    LEFT JOIN class_meetings AS c
      ON c.dataset_id = s.dataset_id AND c.fingerprint = s.class_fingerprint
    LEFT JOIN venue_aliases AS a
      ON a.dataset_id = c.dataset_id AND a.timetable_code = c.timetable_code
    WHERE s.dataset_id = ${id} AND (
      b.fingerprint IS NULL OR c.fingerprint IS NULL OR a.venue_id IS NULL
      OR a.venue_id <> b.venue_id OR c.day <> b.day
      OR c.start_minute <> b.start_minute OR c.end_minute <> b.end_minute
      OR c.week_mask <> b.week_mask
      OR c.fingerprint <> c.course_code || '|' || c.class_index || '|' ||
        c.class_type || '|' || c.class_group || '|' || c.day || '|' ||
        CAST(c.start_minute AS TEXT) || '|' || CAST(c.end_minute AS TEXT) || '|' ||
        c.timetable_code || '|' || CAST(c.week_mask AS TEXT)
      OR b.fingerprint <> b.venue_id || '|' || b.day || '|' ||
        CAST(b.start_minute AS TEXT) || '|' || CAST(b.end_minute AS TEXT) || '|' ||
        CAST(b.week_mask AS TEXT)
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM occupancy_blocks AS b
    WHERE b.dataset_id = ${id} AND NOT EXISTS (
      SELECT 1 FROM occupancy_sources AS s
      WHERE s.dataset_id = b.dataset_id
        AND s.occupancy_fingerprint = b.fingerprint
    )
  )`;
}

function buildActivationSql(datasetId, hash, counts) {
  const id = sqlString(datasetId);
  const sha = sqlString(hash);
  const guard = buildActivationGuard(id, sha, counts);
  const statements = [
    `-- This file is deliberately separate and must run only after 900-validate.sql passes.\nUPDATE dataset_versions\nSET state = 'retained'\nWHERE state = 'active' AND dataset_id <> ${id} AND ${guard};`,
    `UPDATE dataset_versions\nSET state = 'active', activated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')\nWHERE dataset_id = ${id} AND state = 'candidate' AND content_sha256 = ${sha} AND ${guard};`,
    `UPDATE app_state\nSET value = ${id}\nWHERE key = 'active_dataset_id'\n  AND EXISTS (SELECT 1 FROM dataset_versions\n    WHERE dataset_id = ${id} AND state = 'active' AND content_sha256 = ${sha});`,
    `SELECT a.value AS active_dataset_id, d.state, d.content_sha256\nFROM app_state AS a\nLEFT JOIN dataset_versions AS d ON d.dataset_id = a.value\nWHERE a.key = 'active_dataset_id';`,
  ];
  statements.forEach((statement, index) => {
    assertSqlStatementSize(
      "999-activate.sql",
      `statement ${index + 1}`,
      statement,
    );
  });
  return `${statements.join("\n\n")}\n`;
}

async function loadBundle(bundleDirectory) {
  const bundle = resolve(bundleDirectory);
  let manifestRaw;
  try {
    manifestRaw = await readFile(join(bundle, "manifest.json"), "utf8");
  } catch (error) {
    fail(`manifest.json is required (${error.message})`);
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestRaw);
  } catch (error) {
    fail(`manifest.json is invalid JSON (${error.message})`);
  }
  if (!isRecord(manifest)) fail("manifest.json must contain an object");

  const fileBytes = new Map();
  for (const filename of CONTENT_FILES) {
    try {
      fileBytes.set(filename, await readFile(join(bundle, filename)));
    } catch (error) {
      fail(`${filename} is required (${error.message})`);
    }
  }
  const hasher = createHash("sha256");
  for (const filename of [...CONTENT_FILES].sort()) {
    hasher.update(filename, "utf8");
    hasher.update(fileBytes.get(filename));
  }
  const contentSha256 = hasher.digest("hex");
  if (
    typeof manifest.content_sha256 !== "string" ||
    !HASH_PATTERN.test(manifest.content_sha256)
  ) {
    fail("manifest content_sha256 must be 64 lowercase hexadecimal characters");
  }
  if (manifest.content_sha256 !== contentSha256) {
    fail(
      `content hash mismatch: expected ${manifest.content_sha256}, got ${contentSha256}`,
    );
  }
  if (typeof manifest.acadsem !== "string")
    fail("manifest acadsem must be a string");
  const datasetId = `${normalizeAcadsem(manifest.acadsem)}_${contentSha256.slice(0, 16)}`;
  if (manifest.dataset_id !== datasetId) {
    fail(
      `dataset_id mismatch: expected ${datasetId}, got ${String(manifest.dataset_id)}`,
    );
  }
  if (!DATASET_ID_PATTERN.test(datasetId))
    fail(`dataset_id is unsafe: ${datasetId}`);
  if (
    typeof manifest.source_timestamp !== "string" ||
    manifest.source_timestamp.length === 0 ||
    !/[zZ]|[+-]\d\d:\d\d$/.test(manifest.source_timestamp) ||
    Number.isNaN(Date.parse(manifest.source_timestamp))
  ) {
    fail("manifest source_timestamp must be an ISO timestamp with an offset");
  }
  if (!isRecord(manifest.validation))
    fail("manifest validation must be an object");
  if (
    manifest.validation.publishable !== true ||
    !Array.isArray(manifest.validation.errors) ||
    manifest.validation.errors.length !== 0
  ) {
    fail("manifest is not publishable or contains validation errors");
  }
  if (!isRecord(manifest.counts)) fail("manifest counts must be an object");

  const rowsByKey = {};
  for (const table of TABLES) {
    const text = fileBytes.get(table.filename).toString("utf8");
    const rows = [];
    for (const [index, line] of text.split("\n").entries()) {
      if (line.length === 0) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch (error) {
        fail(
          `${table.filename}:${index + 1} is invalid JSON (${error.message})`,
        );
      }
      if (!isRecord(row))
        fail(`${table.filename}:${index + 1} must contain an object`);
      rows.push(row);
    }
    const expected = manifest.counts[table.key];
    if (!Number.isSafeInteger(expected) || expected < 0) {
      fail(`manifest count for ${table.key} must be a non-negative integer`);
    }
    if (expected !== rows.length) {
      fail(
        `count mismatch for ${table.key}: expected ${expected}, got ${rows.length}`,
      );
    }
    rowsByKey[table.key] = rows;
  }
  validateRows(rowsByKey);
  return {
    bundle,
    contentSha256,
    datasetId,
    manifest: { ...manifest, rawText: manifestRaw },
    rowsByKey,
  };
}

export async function renderBundle(
  bundleDirectory,
  outputDirectory,
  options = {},
) {
  if (typeof bundleDirectory !== "string" || bundleDirectory.length === 0) {
    throw new Error("A bundle directory is required");
  }
  const publicationAttemptId = options.publicationAttemptId ?? null;
  if (
    publicationAttemptId !== null &&
    (typeof publicationAttemptId !== "string" ||
      !PUBLICATION_ATTEMPT_PATTERN.test(publicationAttemptId))
  ) {
    throw new Error("Publication attempt ID is unsafe");
  }
  const loaded = await loadBundle(bundleDirectory);
  const ownsOutput = !outputDirectory;
  const output = outputDirectory
    ? resolve(outputDirectory)
    : await mkdtemp(join(tmpdir(), "ntu-room-finder-sql-"));
  if (outputDirectory) await mkdir(output, { recursive: false });

  try {
    const files = [];
    const datasetSql = `-- manifest_json stores the exact validated manifest.json bytes.\nINSERT INTO dataset_versions (\n  dataset_id, acadsem, state, publication_attempt_id, source_timestamp, content_sha256,\n  manifest_json, created_at, activated_at\n) VALUES (\n  ${sqlString(loaded.datasetId)}, ${sqlString(loaded.manifest.acadsem)}, 'candidate', ${publicationAttemptId === null ? "NULL" : sqlString(publicationAttemptId)},\n  ${sqlString(loaded.manifest.source_timestamp)}, ${sqlString(loaded.contentSha256)},\n  ${sqlString(loaded.manifest.rawText)}, ${sqlString(loaded.manifest.source_timestamp)}, NULL\n);\n`;
    assertSqlStatementSize(
      "000-dataset.sql",
      "manifest_json statement",
      datasetSql,
    );
    await writeFile(join(output, "000-dataset.sql"), datasetSql);
    files.push("000-dataset.sql");

    let sequence = 1;
    for (const table of TABLES) {
      const rows = loaded.rowsByKey[table.key];
      const chunks = renderInsertChunks(
        table,
        rows,
        loaded.datasetId,
        loaded.contentSha256,
        publicationAttemptId,
      );
      for (const [chunkIndex, sql] of chunks.entries()) {
        if (sequence > 899) fail("bundle requires more than 899 import files");
        const filename = `${String(sequence).padStart(3, "0")}-${table.slug}-${String(chunkIndex + 1).padStart(3, "0")}.sql`;
        await writeFile(join(output, filename), sql);
        files.push(filename);
        sequence += 1;
      }
    }

    const counts = Object.fromEntries(
      TABLES.map((table) => [table.key, loaded.rowsByKey[table.key].length]),
    );
    const validationSql = buildValidationSql(
      loaded.datasetId,
      loaded.contentSha256,
      counts,
    );
    assertSqlStatementSize(
      "900-validate.sql",
      "validation statement",
      validationSql,
    );
    await writeFile(join(output, "900-validate.sql"), validationSql);
    await writeFile(
      join(output, "999-activate.sql"),
      buildActivationSql(loaded.datasetId, loaded.contentSha256, counts),
    );
    files.push("900-validate.sql", "999-activate.sql");

    return {
      contentSha256: loaded.contentSha256,
      counts,
      datasetId: loaded.datasetId,
      files,
      outputDirectory: output,
    };
  } catch (error) {
    if (ownsOutput) {
      await rm(output, { recursive: true, force: true }).catch(() => {});
    }
    throw error;
  }
}

function parseRenderArgs(argv) {
  let bundle;
  let output;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument !== "--bundle" && argument !== "--output") {
      throw new Error(`Unknown argument: ${argument}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--"))
      throw new Error(`${argument} requires a value`);
    if (argument === "--bundle") {
      if (bundle !== undefined) throw new Error("Duplicate argument: --bundle");
      bundle = value;
    } else {
      if (output !== undefined) throw new Error("Duplicate argument: --output");
      output = value;
    }
    index += 1;
  }
  if (!bundle)
    throw new Error(
      "Usage: render-d1-sql.mjs --bundle <directory> [--output <directory>]",
    );
  return { bundle, output };
}

async function main() {
  const args = parseRenderArgs(process.argv.slice(2));
  const result = await renderBundle(args.bundle, args.output);
  process.stdout.write(
    `Rendered ${result.datasetId} (${result.contentSha256}) to ${result.outputDirectory}\n`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
