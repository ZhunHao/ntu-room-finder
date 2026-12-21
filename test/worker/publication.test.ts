// @vitest-environment node
/// <reference types="node" />

import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import {
  access,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error The publication CLI intentionally remains plain Node.js ESM.
import { CONTENT_FILES, renderBundle } from "../../scripts/render-d1-sql.mjs";
// @ts-expect-error The publication CLI intentionally remains plain Node.js ESM.
import * as publication from "../../scripts/publish-dataset.mjs";

const execFileAsync = promisify(execFile);
const projectRoot = resolve(import.meta.dirname, "../..");
const { parsePublishArgs, publishDataset } = publication;
const temporaryRoots = new Set<string>();

afterEach(async () => {
  const roots = [...temporaryRoots];
  temporaryRoots.clear();
  await Promise.all(
    roots.map((root) => rm(root, { recursive: true, force: true })),
  );
});

type JsonRecord = Record<string, unknown>;

function classMeeting(index = 1): JsonRecord {
  const values = [
    `CZ${String(index).padStart(4, "0")}`,
    String(index),
    "LEC",
    "LE",
    "MON",
    480,
    540,
    "TR+1",
    1,
  ];
  return {
    fingerprint: values.join("|"),
    course_code: values[0],
    class_index: values[1],
    class_type: values[2],
    class_group: values[3],
    day: values[4],
    start_minute: values[5],
    end_minute: values[6],
    timetable_code: values[7],
    week_mask: values[8],
    original_remark: "",
    warning: null,
  };
}

function fixtureRecords(classCount = 1): Record<string, JsonRecord[]> {
  const venueId = "venue-1";
  const blockFingerprint = `${venueId}|MON|480|540|1`;
  const firstClass = classMeeting();
  return {
    calendar_days: [
      {
        date: "2026-08-10",
        weekday: "MON",
        teaching_week: 1,
        period_type: "teaching",
        coverage_status: "supported",
      },
    ],
    venues: [
      {
        venue_id: venueId,
        title: "O'Brien Room",
        identifier: "TR-1",
        building_name: "North Spine",
        floor_name: "1",
        lat: 1.3483,
        lng: 103.6831,
        venue_type: "tutorial_room",
        source_type_names: "Tutorial Room",
        description: "",
        review_status: "confirmed",
        review_notes: null,
      },
    ],
    venue_aliases: [
      {
        timetable_code: "TR+1",
        venue_id: venueId,
        match_method: "confirmed",
        confirmation_note: "Registrar's confirmation",
      },
    ],
    class_meetings: Array.from({ length: classCount }, (_, index) =>
      classMeeting(index + 1),
    ),
    occupancy_blocks: [
      {
        fingerprint: blockFingerprint,
        venue_id: venueId,
        day: "MON",
        start_minute: 480,
        end_minute: 540,
        week_mask: 1,
      },
    ],
    occupancy_sources: [
      {
        occupancy_fingerprint: blockFingerprint,
        class_fingerprint: firstClass.fingerprint,
      },
    ],
  };
}

async function writeBundle(
  root: string,
  options: {
    acadsem?: string;
    classCount?: number;
    mutateRecords?: (records: Record<string, JsonRecord[]>) => void;
    manifestMutation?: (manifest: JsonRecord) => void;
  } = {},
): Promise<{ bundle: string; datasetId: string; hash: string }> {
  const bundle = join(root, "bundle");
  await mkdir(bundle, { recursive: true });
  const records = fixtureRecords(options.classCount);
  options.mutateRecords?.(records);

  const filenameToKey = {
    "calendar_days.jsonl": "calendar_days",
    "class_meetings.jsonl": "class_meetings",
    "occupancy_blocks.jsonl": "occupancy_blocks",
    "occupancy_sources.jsonl": "occupancy_sources",
    "venue_aliases.jsonl": "venue_aliases",
    "venues.jsonl": "venues",
  } as const;
  const bytes = new Map<string, string>();
  for (const filename of CONTENT_FILES as readonly (keyof typeof filenameToKey)[]) {
    const content = records[filenameToKey[filename]]
      .map((record) => `${JSON.stringify(record)}\n`)
      .join("");
    bytes.set(filename, content);
    await writeFile(join(bundle, filename), content);
  }

  const hasher = createHash("sha256");
  for (const filename of [...CONTENT_FILES].sort()) {
    hasher.update(filename, "utf8");
    hasher.update(bytes.get(filename)!, "utf8");
  }
  const hash = hasher.digest("hex");
  const acadsem = options.acadsem ?? "AY 2026/27; S1";
  const normalized =
    acadsem.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "unknown";
  const datasetId = `${normalized}_${hash.slice(0, 16)}`;
  const counts = Object.fromEntries(
    Object.entries(records).map(([key, rows]) => [key, rows.length]),
  );
  const manifest: JsonRecord = {
    acadsem,
    content_sha256: hash,
    counts,
    dataset_id: datasetId,
    source_hashes: {},
    source_timestamp: "2026-09-10T00:00:00Z",
    validation: { publishable: true, errors: [], warnings: [] },
  };
  options.manifestMutation?.(manifest);
  await writeFile(
    join(bundle, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return { bundle, datasetId, hash };
}

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ntu-room-publication-"));
  temporaryRoots.add(root);
  return root;
}

let cleanupProbeRoot = "";

describe.sequential("temporary publication resources", () => {
  it("creates a temporary root for a test", async () => {
    cleanupProbeRoot = await tempRoot();
    await expect(access(cleanupProbeRoot)).resolves.toBeUndefined();
  });

  it("removes temporary roots after every test", async () => {
    await expect(access(cleanupProbeRoot)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});

async function runWrangler(args: string[]): Promise<string> {
  const result = await execFileAsync("npx", ["wrangler", ...args], {
    cwd: projectRoot,
    maxBuffer: 10 * 1024 * 1024,
  });
  return result.stdout;
}

async function prepareDatabase(persistTo: string): Promise<void> {
  await runWrangler([
    "d1",
    "migrations",
    "apply",
    "ntu-room-finder",
    "--local",
    "--persist-to",
    persistTo,
  ]);
}

async function queryDatabase(
  persistTo: string,
  sql: string,
): Promise<Record<string, unknown>[]> {
  const stdout = await runWrangler([
    "d1",
    "execute",
    "ntu-room-finder",
    "--local",
    "--persist-to",
    persistTo,
    "--json",
    "--command",
    sql,
  ]);
  const parsed = JSON.parse(stdout) as Array<{
    results: Record<string, unknown>[];
  }>;
  return parsed[0].results;
}

async function publish(
  bundle: string,
  persistTo: string,
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(
    "node",
    [
      "scripts/publish-dataset.mjs",
      "--bundle",
      bundle,
      "--database",
      "ntu-room-finder",
      "--local",
      "--persist-to",
      persistTo,
    ],
    { cwd: projectRoot, maxBuffer: 10 * 1024 * 1024 },
  );
}

describe("D1 SQL renderer", () => {
  it("renders deterministic numbered candidate, data, validation, and activation files", async () => {
    const root = await tempRoot();
    const { bundle, datasetId } = await writeBundle(root);
    const firstOutput = join(root, "sql-1");
    const secondOutput = join(root, "sql-2");

    const first = await renderBundle(bundle, firstOutput);
    await renderBundle(bundle, secondOutput);
    const filenames = await readdir(firstOutput);

    expect(first.datasetId).toBe(datasetId);
    expect(first.datasetId).toMatch(/^[A-Za-z0-9._-]+$/);
    expect(filenames[0]).toBe("000-dataset.sql");
    expect(filenames).toContain("900-validate.sql");
    expect(filenames.at(-1)).toBe("999-activate.sql");
    await expect(
      readFile(join(firstOutput, "000-dataset.sql"), "utf8"),
    ).resolves.toMatch(/'candidate'/);

    for (const filename of filenames) {
      const sql = await readFile(join(firstOutput, filename), "utf8");
      await expect(
        readFile(join(secondOutput, filename), "utf8"),
      ).resolves.toBe(sql);
      expect(Buffer.byteLength(sql, "utf8")).toBeLessThan(100_000);
      expect(sql).not.toMatch(/\b(?:BEGIN|COMMIT)\b/i);
      if (filename >= "001" && filename <= "899") {
        expect(sql).toContain(`'${datasetId}'`);
        expect(sql).not.toContain("app_state");
        expect(
          sql
            .split("\n")
            .filter((line) => line.startsWith("  ("))
            .every((line) => line.includes(`'${datasetId}'`)),
        ).toBe(true);
      }
    }

    const venueSql = await readFile(
      join(
        firstOutput,
        filenames.find((name) => name.includes("venues"))!,
      ),
      "utf8",
    );
    expect(venueSql).toContain("O''Brien Room");
    expect(venueSql).toContain("NULL");
    const activation = await readFile(
      join(firstOutput, "999-activate.sql"),
      "utf8",
    );
    expect(activation).toMatch(
      /state = 'retained'[\s\S]+state = 'active'[\s\S]+app_state/,
    );
  });

  it("limits each insert file to 500 rows", async () => {
    const root = await tempRoot();
    const { bundle } = await writeBundle(root, { classCount: 501 });
    const output = join(root, "sql");
    await renderBundle(bundle, output);

    const classFiles = (await readdir(output)).filter((name) =>
      name.includes("class-meetings"),
    );
    expect(classFiles).toHaveLength(2);
    const rowCounts = await Promise.all(
      classFiles.map(
        async (filename) =>
          (await readFile(join(output, filename), "utf8"))
            .split("\n")
            .filter((line) => line.startsWith("  (")).length,
      ),
    );
    expect(rowCounts).toEqual([500, 1]);
  });

  it("keeps escaped multibyte SQL statements below D1's byte limit", async () => {
    const root = await tempRoot();
    const { bundle } = await writeBundle(root, {
      classCount: 500,
      mutateRecords: (records) => {
        for (const meeting of records.class_meetings) {
          meeting.original_remark = `Registrar's ${"界".repeat(120)}`;
        }
      },
    });
    const output = join(root, "sql");
    await renderBundle(bundle, output);

    const classFiles = (await readdir(output)).filter((name) =>
      name.includes("class-meetings"),
    );
    expect(classFiles.length).toBeGreaterThan(1);
    for (const filename of classFiles) {
      const sql = await readFile(join(output, filename), "utf8");
      expect(Buffer.byteLength(sql, "utf8")).toBeLessThan(100_000);
      expect(sql).toContain("Registrar''s");
    }
  });

  it("rejects a single escaped row that exceeds D1's byte limit", async () => {
    const root = await tempRoot();
    const { bundle } = await writeBundle(root, {
      mutateRecords: (records) => {
        records.class_meetings[0].original_remark = "界".repeat(40_000);
      },
    });

    await expect(renderBundle(bundle, join(root, "sql"))).rejects.toThrow(
      /class_meetings.*row 1.*\d+ bytes.*100000 bytes/i,
    );
  });

  it("rejects oversized escaped manifest metadata and removes owned temp output", async () => {
    const root = await tempRoot();
    const { bundle } = await writeBundle(root, {
      manifestMutation: (manifest) => {
        (manifest.validation as JsonRecord).warnings = ["界".repeat(40_000)];
      },
    });
    const ownedTemp = join(root, "renderer-temp");
    await mkdir(ownedTemp);

    await expect(
      execFileAsync("node", ["scripts/render-d1-sql.mjs", "--bundle", bundle], {
        cwd: projectRoot,
        env: {
          ...process.env,
          TMPDIR: ownedTemp,
          TMP: ownedTemp,
          TEMP: ownedTemp,
        },
      }),
    ).rejects.toMatchObject({
      stderr: expect.stringMatching(
        /000-dataset\.sql.*manifest_json.*\d+ bytes.*100000 bytes/i,
      ),
    });
    await expect(readdir(ownedTemp)).resolves.toEqual([]);
  });

  it("rejects oversized validation SQL caused by a long dataset ID", async () => {
    const root = await tempRoot();
    const { bundle } = await writeBundle(root, {
      acadsem: "A".repeat(10_000),
    });

    await expect(renderBundle(bundle, join(root, "sql"))).rejects.toThrow(
      /900-validate\.sql.*\d+ bytes.*100000 bytes/i,
    );
  });

  it("renders a dataset ID whose generated guards remain below the byte limit", async () => {
    const root = await tempRoot();
    const { bundle } = await writeBundle(root, {
      acadsem: "A".repeat(6_000),
    });
    const output = join(root, "sql");

    await renderBundle(bundle, output);

    const validationSql = await readFile(
      join(output, "900-validate.sql"),
      "utf8",
    );
    expect(Buffer.byteLength(validationSql, "utf8")).toBeGreaterThan(90_000);
    expect(Buffer.byteLength(validationSql, "utf8")).toBeLessThan(100_000);
  });

  it("rejects tampered content and invalid or unpublishable manifests", async () => {
    const root = await tempRoot();
    const valid = await writeBundle(join(root, "tampered"));
    await writeFile(join(valid.bundle, "venues.jsonl"), "{}\n", { flag: "a" });
    await expect(
      renderBundle(valid.bundle, join(root, "tampered-sql")),
    ).rejects.toThrow(/content hash mismatch/i);

    const unpublished = await writeBundle(join(root, "unpublished"), {
      manifestMutation: (manifest) => {
        manifest.validation = { publishable: false, errors: ["not confirmed"] };
      },
    });
    await expect(
      renderBundle(unpublished.bundle, join(root, "unpublished-sql")),
    ).rejects.toThrow(/not publishable/i);

    const wrongCount = await writeBundle(join(root, "wrong-count"), {
      manifestMutation: (manifest) => {
        (manifest.counts as JsonRecord).venues = 99;
      },
    });
    await expect(
      renderBundle(wrongCount.bundle, join(root, "wrong-count-sql")),
    ).rejects.toThrow(/count mismatch/i);
  });

  it.each([
    [
      "noncanonical weekday",
      (r: Record<string, JsonRecord[]>) =>
        (r.calendar_days[0].weekday = "Monday"),
    ],
    [
      "unsupported teaching week",
      (r: Record<string, JsonRecord[]>) =>
        (r.calendar_days[0].teaching_week = 14),
    ],
    [
      "invalid venue type",
      (r: Record<string, JsonRecord[]>) => (r.venues[0].venue_type = "office"),
    ],
    [
      "nonfinite coordinate",
      (r: Record<string, JsonRecord[]>) => (r.venues[0].lat = 1e999),
    ],
    [
      "noncanonical class fingerprint",
      (r: Record<string, JsonRecord[]>) =>
        (r.class_meetings[0].fingerprint = "wrong"),
    ],
    [
      "noncanonical occupancy fingerprint",
      (r: Record<string, JsonRecord[]>) =>
        (r.occupancy_blocks[0].fingerprint = "wrong"),
    ],
    [
      "broken source",
      (r: Record<string, JsonRecord[]>) =>
        (r.occupancy_sources[0].class_fingerprint = "missing"),
    ],
  ])("rejects %s before emitting SQL", async (_name, mutateRecords) => {
    const root = await tempRoot();
    const { bundle } = await writeBundle(root, { mutateRecords });
    await expect(renderBundle(bundle, join(root, "sql"))).rejects.toThrow(
      /invalid/i,
    );
  });
});

describe("publisher arguments", () => {
  it("rejects missing, duplicate, unknown, conflicting, and remote persistence arguments", () => {
    expect(() => parsePublishArgs([])).toThrow(/--bundle/);
    expect(() =>
      parsePublishArgs([
        "--bundle",
        "a",
        "--bundle",
        "b",
        "--database",
        "db",
        "--local",
      ]),
    ).toThrow(/duplicate/i);
    expect(() => parsePublishArgs(["--wat", "x"])).toThrow(/unknown/i);
    expect(() =>
      parsePublishArgs([
        "--bundle",
        "a",
        "--database",
        "db",
        "--local",
        "--remote",
      ]),
    ).toThrow(/exactly one/i);
    expect(() =>
      parsePublishArgs([
        "--bundle",
        "a",
        "--database",
        "db",
        "--remote",
        "--persist-to",
        "state",
      ]),
    ).toThrow(/persist.*remote/i);
    expect(
      parsePublishArgs(["--bundle", "a", "--database", "db", "--remote"])
        .activate,
    ).toBe(true);
    expect(
      parsePublishArgs([
        "--bundle",
        "a",
        "--database",
        "db",
        "--remote",
        "--no-activate",
      ]).activate,
    ).toBe(false);
  });

  it("rejects the local-dev sentinel before a remote command", async () => {
    const root = await tempRoot();
    const { bundle } = await writeBundle(root);
    await writeFile(
      join(root, "wrangler.jsonc"),
      JSON.stringify({
        d1_databases: [
          {
            binding: "DB",
            database_name: "ntu-room-finder",
            database_id: "local-dev",
          },
        ],
      }),
    );
    let commands = 0;
    await expect(
      publishDataset(
        parsePublishArgs([
          "--bundle",
          bundle,
          "--database",
          "ntu-room-finder",
          "--remote",
        ]),
        {
          projectDirectory: root,
          execFile: async () => {
            commands += 1;
            throw new Error(
              "Remote commands must not run for a local sentinel",
            );
          },
        },
      ),
    ).rejects.toThrow(/local-dev/);
    expect(commands).toBe(0);
  });
});

describe("publication orchestration", () => {
  it("runs remote validation SQL as a JSON command", async () => {
    const root = await tempRoot();
    const datasetId = "AY_2026_27_S1_bbbbbbbbbbbbbbbb";
    const hash = "b".repeat(64);
    const counts = {
      calendar_days: 0,
      venues: 0,
      venue_aliases: 0,
      class_meetings: 0,
      occupancy_blocks: 0,
      occupancy_sources: 0,
    };
    const validationSql = "-- validation command marker\nSELECT 1;\n";
    const validationCommandSql = "SELECT 1;\n";
    const validationRow = {
      dataset_row_count: 1,
      candidate_match_count: 1,
      ...Object.fromEntries(
        Object.entries(counts).flatMap(([key, count]) => [
          [`expected_${key}`, count],
          [`${key}_count`, count],
        ]),
      ),
      foreign_key_violations: 0,
      calendar_integrity_violations: 0,
      venue_integrity_violations: 0,
      alias_integrity_violations: 0,
      class_integrity_violations: 0,
      occupancy_integrity_violations: 0,
      source_integrity_violations: 0,
      sourceless_blocks: 0,
    };
    const calls: string[][] = [];
    await writeFile(
      join(root, "wrangler.jsonc"),
      JSON.stringify({
        d1_databases: [
          {
            binding: "DB",
            database_name: "test-db",
            database_id: "real-remote-id",
          },
        ],
      }),
    );
    await writeFile(join(root, "900-validate.sql"), validationSql);

    await publishDataset(
      {
        bundle: "unused",
        database: "test-db",
        local: false,
        remote: true,
        mode: "--remote",
      },
      {
        projectDirectory: root,
        keepRenderedOutput: true,
        renderBundle: async () => ({
          contentSha256: hash,
          counts,
          datasetId,
          files: ["000-dataset.sql", "900-validate.sql", "999-activate.sql"],
          outputDirectory: root,
        }),
        execFile: async (_command: string, args: string[]) => {
          calls.push(args);
          const fileIndex = args.indexOf("--file");
          if (fileIndex !== -1) {
            const filename = basename(args[fileIndex + 1]);
            if (filename === "900-validate.sql") {
              return {
                stdout: JSON.stringify([
                  {
                    success: true,
                    results: [
                      {
                        "Total queries executed": 1,
                        "Rows read": 1,
                        "Rows written": 0,
                      },
                    ],
                  },
                ]),
                stderr: "",
              };
            }
            return { stdout: "", stderr: "" };
          }
          const sql = args[args.indexOf("--command") + 1];
          if (sql.startsWith("SELECT dataset_id")) {
            return {
              stdout: JSON.stringify([{ success: true, results: [] }]),
              stderr: "",
            };
          }
          if (sql === validationCommandSql) {
            return {
              stdout: JSON.stringify([
                { success: true, results: [validationRow] },
              ]),
              stderr: "",
            };
          }
          return {
            stdout: JSON.stringify([
              {
                success: true,
                results: [
                  {
                    active_dataset_id: datasetId,
                    state: "active",
                    content_sha256: hash,
                  },
                ],
              },
            ]),
            stderr: "",
          };
        },
      },
    );

    const validationCall = calls.find((args) =>
      args.includes(validationCommandSql),
    );
    expect(validationCall).toEqual(
      expect.arrayContaining([
        "--remote",
        "--json",
        "--command",
        validationCommandSql,
      ]),
    );
    expect(validationCall).not.toContain("--file");
  });

  it("stages a validated candidate without activating it when asked", async () => {
    const root = await tempRoot();
    const datasetId = "AY_2026_27_S1_bbbbbbbbbbbbbbbb";
    const hash = "b".repeat(64);
    const counts = {
      calendar_days: 0,
      venues: 0,
      venue_aliases: 0,
      class_meetings: 0,
      occupancy_blocks: 0,
      occupancy_sources: 0,
    };
    const validationSql = "-- validation command marker\nSELECT 1;\n";
    const validationCommandSql = "SELECT 1;\n";
    const validationRow = {
      dataset_row_count: 1,
      candidate_match_count: 1,
      ...Object.fromEntries(
        Object.entries(counts).flatMap(([key, count]) => [
          [`expected_${key}`, count],
          [`${key}_count`, count],
        ]),
      ),
      foreign_key_violations: 0,
      calendar_integrity_violations: 0,
      venue_integrity_violations: 0,
      alias_integrity_violations: 0,
      class_integrity_violations: 0,
      occupancy_integrity_violations: 0,
      source_integrity_violations: 0,
      sourceless_blocks: 0,
    };
    const calls: string[][] = [];
    await writeFile(
      join(root, "wrangler.jsonc"),
      JSON.stringify({
        d1_databases: [
          {
            binding: "DB",
            database_name: "test-db",
            database_id: "real-remote-id",
          },
        ],
      }),
    );
    await writeFile(join(root, "900-validate.sql"), validationSql);

    const result = await publishDataset(
      {
        bundle: "unused",
        database: "test-db",
        local: false,
        remote: true,
        mode: "--remote",
        activate: false,
      },
      {
        projectDirectory: root,
        keepRenderedOutput: true,
        renderBundle: async () => ({
          contentSha256: hash,
          counts,
          datasetId,
          files: ["000-dataset.sql", "900-validate.sql", "999-activate.sql"],
          outputDirectory: root,
        }),
        execFile: async (_command: string, args: string[]) => {
          calls.push(args);
          const fileIndex = args.indexOf("--file");
          if (fileIndex !== -1) {
            const filename = basename(args[fileIndex + 1]);
            if (filename === "900-validate.sql") {
              return {
                stdout: JSON.stringify([
                  {
                    success: true,
                    results: [
                      {
                        "Total queries executed": 1,
                        "Rows read": 1,
                        "Rows written": 0,
                      },
                    ],
                  },
                ]),
                stderr: "",
              };
            }
            return { stdout: "", stderr: "" };
          }
          const sql = args[args.indexOf("--command") + 1];
          if (sql.startsWith("SELECT dataset_id")) {
            return {
              stdout: JSON.stringify([{ success: true, results: [] }]),
              stderr: "",
            };
          }
          if (sql === validationCommandSql) {
            return {
              stdout: JSON.stringify([
                { success: true, results: [validationRow] },
              ]),
              stderr: "",
            };
          }
          return {
            stdout: JSON.stringify([
              {
                success: true,
                results: [
                  {
                    active_dataset_id: datasetId,
                    state: "active",
                    content_sha256: hash,
                  },
                ],
              },
            ]),
            stderr: "",
          };
        },
      },
    );

    const validationCall = calls.find((args) =>
      args.includes(validationCommandSql),
    );
    expect(validationCall).toEqual(
      expect.arrayContaining([
        "--remote",
        "--json",
        "--command",
        validationCommandSql,
      ]),
    );
    expect(validationCall).not.toContain("--file");
    expect(result).toMatchObject({ datasetId, staged: true });
    expect(
      calls.some((args) =>
        args.some((arg) => arg.endsWith("999-activate.sql")),
      ),
    ).toBe(false);
    expect(
      calls.some((args) =>
        args.some((arg) => arg.includes("active_dataset_id")),
      ),
    ).toBe(false);
  });

  it("imports the highest numbered 899 data file", async () => {
    const root = await tempRoot();
    const datasetId = "AY_2026_27_S1_aaaaaaaaaaaaaaaa";
    const hash = "a".repeat(64);
    const counts = {
      calendar_days: 0,
      venues: 0,
      venue_aliases: 0,
      class_meetings: 0,
      occupancy_blocks: 0,
      occupancy_sources: 0,
    };
    const validationRow = {
      dataset_row_count: 1,
      candidate_match_count: 1,
      ...Object.fromEntries(
        Object.entries(counts).flatMap(([key, count]) => [
          [`expected_${key}`, count],
          [`${key}_count`, count],
        ]),
      ),
      foreign_key_violations: 0,
      calendar_integrity_violations: 0,
      venue_integrity_violations: 0,
      alias_integrity_violations: 0,
      class_integrity_violations: 0,
      occupancy_integrity_violations: 0,
      source_integrity_violations: 0,
      sourceless_blocks: 0,
    };
    const executedFiles: string[] = [];
    await writeFile(
      join(root, "900-validate.sql"),
      "SELECT 'candidate_match_count';\n",
    );

    await publishDataset(
      {
        bundle: "unused",
        database: "test-db",
        local: true,
        remote: false,
        mode: "--local",
      },
      {
        projectDirectory: root,
        keepRenderedOutput: true,
        renderBundle: async () => ({
          contentSha256: hash,
          counts,
          datasetId,
          files: [
            "000-dataset.sql",
            "899-final-data.sql",
            "900-validate.sql",
            "999-activate.sql",
          ],
          outputDirectory: root,
        }),
        execFile: async (_command: string, args: string[]) => {
          const fileIndex = args.indexOf("--file");
          if (fileIndex !== -1) {
            const filename = basename(args[fileIndex + 1]);
            executedFiles.push(filename);
            if (filename === "900-validate.sql") {
              return {
                stdout: JSON.stringify([
                  { success: true, results: [validationRow] },
                ]),
                stderr: "",
              };
            }
            return { stdout: "", stderr: "" };
          }
          const sql = args[args.indexOf("--command") + 1];
          if (sql.startsWith("SELECT dataset_id")) {
            return {
              stdout: JSON.stringify([{ success: true, results: [] }]),
              stderr: "",
            };
          }
          if (sql.includes("candidate_match_count")) {
            return {
              stdout: JSON.stringify([
                { success: true, results: [validationRow] },
              ]),
              stderr: "",
            };
          }
          return {
            stdout: JSON.stringify([
              {
                success: true,
                results: [
                  {
                    active_dataset_id: datasetId,
                    state: "active",
                    content_sha256: hash,
                  },
                ],
              },
            ]),
            stderr: "",
          };
        },
      },
    );

    expect(executedFiles).toEqual([
      "000-dataset.sql",
      "899-final-data.sql",
      "999-activate.sql",
    ]);
  });
});

describe.sequential("local D1 publication", () => {
  it("publishes, preserves apostrophes, and makes an identical active bundle a no-op", async () => {
    const root = await tempRoot();
    const persistTo = join(root, "state");
    const { bundle, datasetId } = await writeBundle(root);
    await prepareDatabase(persistTo);

    const first = await publish(bundle, persistTo);
    expect(first.stdout).toContain(`Active dataset: ${datasetId}`);
    const rows = await queryDatabase(
      persistTo,
      `SELECT d.dataset_id, d.state, v.title
       FROM app_state AS a
       JOIN dataset_versions AS d ON d.dataset_id = a.value
       JOIN venues AS v ON v.dataset_id = d.dataset_id
       WHERE a.key = 'active_dataset_id'`,
    );
    expect(rows).toEqual([
      { dataset_id: datasetId, state: "active", title: "O'Brien Room" },
    ]);

    const second = await publish(bundle, persistTo);
    expect(second.stdout).toMatch(/already active.*no-op/i);
  });

  it("marks a candidate failed for a broken foreign key and preserves the old pointer", async () => {
    const root = await tempRoot();
    const persistTo = join(root, "state");
    const old = await writeBundle(join(root, "old"), { acadsem: "2026;1" });
    const next = await writeBundle(join(root, "next"), {
      acadsem: "2026;2",
      mutateRecords: (records) => {
        records.venues[0].title = "O'Brien Room Two";
        records.venue_aliases[0].venue_id = "missing-venue";
      },
    });
    await prepareDatabase(persistTo);
    await publish(old.bundle, persistTo);

    await expect(publish(next.bundle, persistTo)).rejects.toMatchObject({
      stderr: expect.stringMatching(/foreign key constraint failed/i),
    });
    expect(
      await queryDatabase(
        persistTo,
        `SELECT
          (SELECT value FROM app_state WHERE key = 'active_dataset_id') AS active_id,
          (SELECT state FROM dataset_versions WHERE dataset_id = '${next.datasetId}') AS failed_state`,
      ),
    ).toEqual([{ active_id: old.datasetId, failed_state: "failed" }]);

    await expect(publish(next.bundle, persistTo)).rejects.toMatchObject({
      stderr: expect.stringMatching(/foreign key constraint failed/i),
    });
    expect(
      await queryDatabase(
        persistTo,
        `SELECT
          (SELECT COUNT(*) FROM dataset_versions WHERE dataset_id = '${next.datasetId}') AS versions,
          (SELECT COUNT(*) FROM venues WHERE dataset_id = '${next.datasetId}') AS imported_venues`,
      ),
    ).toEqual([{ versions: 1, imported_venues: 1 }]);
  });

  it("replaces an incomplete matching candidate and resumes an intact candidate", async () => {
    const root = await tempRoot();
    const persistTo = join(root, "state");
    const incomplete = await writeBundle(join(root, "incomplete"), {
      acadsem: "retry;1",
    });
    await prepareDatabase(persistTo);
    const rendered = await renderBundle(
      incomplete.bundle,
      join(root, "rendered"),
    );
    await runWrangler([
      "d1",
      "execute",
      "ntu-room-finder",
      "--local",
      "--persist-to",
      persistTo,
      "--file",
      join(root, "rendered", "000-dataset.sql"),
    ]);
    await runWrangler([
      "d1",
      "execute",
      "ntu-room-finder",
      "--local",
      "--persist-to",
      persistTo,
      "--command",
      `INSERT INTO venues (
        dataset_id, venue_id, title, lat, lng, venue_type, source_type_names, review_status
      ) VALUES ('${incomplete.datasetId}', 'stale', 'Stale', 1, 1, 'tutorial_room', 'x', 'x')`,
    ]);

    await publish(incomplete.bundle, persistTo);
    expect(
      await queryDatabase(
        persistTo,
        `SELECT
          (SELECT COUNT(*) FROM dataset_versions WHERE dataset_id = '${incomplete.datasetId}') AS versions,
          (SELECT COUNT(*) FROM venues WHERE dataset_id = '${incomplete.datasetId}') AS venues,
          (SELECT COUNT(*) FROM venues WHERE dataset_id = '${incomplete.datasetId}' AND venue_id = 'stale') AS stale`,
      ),
    ).toEqual([{ versions: 1, venues: 1, stale: 0 }]);

    const resume = await writeBundle(join(root, "resume"), {
      acadsem: "resume;1",
      mutateRecords: (records) => {
        records.venues[0].title = "O'Brien Resume Room";
      },
    });
    const resumeSql = join(root, "resume-sql");
    await renderBundle(resume.bundle, resumeSql);
    for (const filename of (await readdir(resumeSql)).filter(
      (name) => name >= "000" && name <= "899",
    )) {
      await runWrangler([
        "d1",
        "execute",
        "ntu-room-finder",
        "--local",
        "--persist-to",
        persistTo,
        "--file",
        join(resumeSql, filename),
      ]);
    }
    const resumed = await publish(resume.bundle, persistTo);
    expect(resumed.stdout).toMatch(/resuming intact candidate/i);
    expect(
      await queryDatabase(
        persistTo,
        `SELECT value FROM app_state WHERE key = 'active_dataset_id'`,
      ),
    ).toEqual([{ value: resume.datasetId }]);
    expect(rendered.contentSha256).toBe(incomplete.hash);
  });

  it("resumes an intact candidate after manifest metadata and formatting change", async () => {
    const root = await tempRoot();
    const persistTo = join(root, "state");
    const candidate = await writeBundle(root, { acadsem: "resume;metadata" });
    await prepareDatabase(persistTo);
    const sqlDirectory = join(root, "candidate-sql");
    await renderBundle(candidate.bundle, sqlDirectory);
    for (const filename of (await readdir(sqlDirectory)).filter(
      (name) => Number.parseInt(name.slice(0, 3), 10) <= 899,
    )) {
      await runWrangler([
        "d1",
        "execute",
        "ntu-room-finder",
        "--local",
        "--persist-to",
        persistTo,
        "--file",
        join(sqlDirectory, filename),
      ]);
    }

    const manifestPath = join(candidate.bundle, "manifest.json");
    const manifest = JSON.parse(
      await readFile(manifestPath, "utf8"),
    ) as JsonRecord;
    manifest.source_timestamp = "2026-09-11T00:00:00Z";
    await writeFile(manifestPath, JSON.stringify(manifest));

    const resumed = await publish(candidate.bundle, persistTo);
    expect(resumed.stdout).toMatch(/resuming intact candidate/i);
    expect(
      await queryDatabase(
        persistTo,
        "SELECT value FROM app_state WHERE key = 'active_dataset_id'",
      ),
    ).toEqual([{ value: candidate.datasetId }]);
  });

  it("does not activate an incomplete replacement after stale validation", async () => {
    const root = await tempRoot();
    const persistTo = join(root, "state");
    const old = await writeBundle(join(root, "old"), {
      acadsem: "race;old",
    });
    const next = await writeBundle(join(root, "next"), {
      acadsem: "race;next",
      mutateRecords: (records) => {
        records.venues[0].title = "Replacement Room";
      },
    });
    await prepareDatabase(persistTo);
    await publish(old.bundle, persistTo);
    const rendered = await renderBundle(
      next.bundle,
      join(root, "next-rendered"),
    );
    let replaced = false;

    const publishing = publishDataset(
      {
        bundle: next.bundle,
        database: "ntu-room-finder",
        local: true,
        remote: false,
        mode: "--local",
        persistTo,
      },
      {
        projectDirectory: projectRoot,
        keepRenderedOutput: true,
        renderBundle: async () => rendered,
        execFile: async (command: string, args: string[]) => {
          const result = await execFileAsync(command, args, {
            cwd: projectRoot,
            maxBuffer: 20 * 1024 * 1024,
          });
          const fileIndex = args.indexOf("--file");
          const commandIndex = args.indexOf("--command");
          const isValidation =
            (fileIndex !== -1 &&
              basename(args[fileIndex + 1]) === "900-validate.sql") ||
            (commandIndex !== -1 &&
              args[commandIndex + 1].includes("candidate_match_count"));
          if (isValidation && !replaced) {
            replaced = true;
            await runWrangler([
              "d1",
              "execute",
              "ntu-room-finder",
              "--local",
              "--persist-to",
              persistTo,
              "--command",
              `DELETE FROM dataset_versions WHERE dataset_id = '${next.datasetId}'`,
            ]);
            await runWrangler([
              "d1",
              "execute",
              "ntu-room-finder",
              "--local",
              "--persist-to",
              persistTo,
              "--file",
              join(rendered.outputDirectory, "000-dataset.sql"),
            ]);
          }
          return result;
        },
      },
    );

    await expect(publishing).rejects.toThrow(/activation verification/i);
    expect(replaced).toBe(true);
    expect(
      await queryDatabase(
        persistTo,
        `SELECT
          (SELECT value FROM app_state WHERE key = 'active_dataset_id') AS active_id,
          (SELECT state FROM dataset_versions WHERE dataset_id = '${next.datasetId}') AS replacement_state,
          (SELECT COUNT(*) FROM venues WHERE dataset_id = '${next.datasetId}') AS replacement_venues`,
      ),
    ).toEqual([
      {
        active_id: old.datasetId,
        replacement_state: "candidate",
        replacement_venues: 0,
      },
    ]);
  });

  it("does not mark a replacement attempt failed after losing import ownership", async () => {
    const root = await tempRoot();
    const persistTo = join(root, "state");
    const candidate = await writeBundle(root, {
      acadsem: "race;import-owner",
    });
    await prepareDatabase(persistTo);
    const attemptA = "publication-attempt-a";
    const attemptB = "publication-attempt-b";
    const renderedA = await renderBundle(
      candidate.bundle,
      join(root, "attempt-a"),
      { publicationAttemptId: attemptA },
    );
    const renderedB = await renderBundle(
      candidate.bundle,
      join(root, "attempt-b"),
      { publicationAttemptId: attemptB },
    );
    const collidingFile = renderedA.files.find((name: string) =>
      name.includes("venues"),
    )!;
    let replaced = false;

    await expect(
      publishDataset(
        {
          bundle: candidate.bundle,
          database: "ntu-room-finder",
          local: true,
          remote: false,
          mode: "--local",
          persistTo,
        },
        {
          projectDirectory: projectRoot,
          publicationAttemptId: attemptA,
          keepRenderedOutput: true,
          renderBundle: async () => renderedA,
          execFile: async (command: string, args: string[]) => {
            const fileIndex = args.indexOf("--file");
            if (
              !replaced &&
              fileIndex !== -1 &&
              basename(args[fileIndex + 1]) === collidingFile
            ) {
              replaced = true;
              await runWrangler([
                "d1",
                "execute",
                "ntu-room-finder",
                "--local",
                "--persist-to",
                persistTo,
                "--command",
                `DELETE FROM dataset_versions WHERE dataset_id = '${candidate.datasetId}'`,
              ]);
              await runWrangler([
                "d1",
                "execute",
                "ntu-room-finder",
                "--local",
                "--persist-to",
                persistTo,
                "--file",
                join(renderedB.outputDirectory, "000-dataset.sql"),
              ]);
              await runWrangler([
                "d1",
                "execute",
                "ntu-room-finder",
                "--local",
                "--persist-to",
                persistTo,
                "--file",
                join(renderedB.outputDirectory, collidingFile),
              ]);
            }
            return execFileAsync(command, args, {
              cwd: projectRoot,
              maxBuffer: 20 * 1024 * 1024,
            });
          },
        },
      ),
    ).rejects.toThrow(/publication validation count mismatch/i);

    expect(replaced).toBe(true);
    expect(
      await queryDatabase(
        persistTo,
        `SELECT state, publication_attempt_id
         FROM dataset_versions
         WHERE dataset_id = '${candidate.datasetId}'`,
      ),
    ).toEqual([{ state: "candidate", publication_attempt_id: attemptB }]);

    const completed = await publishDataset(
      {
        bundle: candidate.bundle,
        database: "ntu-room-finder",
        local: true,
        remote: false,
        mode: "--local",
        persistTo,
      },
      {
        projectDirectory: projectRoot,
        publicationAttemptId: attemptB,
      },
    );
    expect(completed.datasetId).toBe(candidate.datasetId);
    expect(
      await queryDatabase(
        persistTo,
        `SELECT state, publication_attempt_id
         FROM dataset_versions
         WHERE dataset_id = '${candidate.datasetId}'`,
      ),
    ).toEqual([{ state: "active", publication_attempt_id: attemptB }]);
  });

  it("accepts a matching dataset activated by another publisher", async () => {
    const root = await tempRoot();
    const persistTo = join(root, "state");
    const candidate = await writeBundle(root, {
      acadsem: "race;matching",
    });
    await prepareDatabase(persistTo);
    const rendered = await renderBundle(
      candidate.bundle,
      join(root, "candidate-rendered"),
    );
    let activatedByPeer = false;

    const published = await publishDataset(
      {
        bundle: candidate.bundle,
        database: "ntu-room-finder",
        local: true,
        remote: false,
        mode: "--local",
        persistTo,
      },
      {
        projectDirectory: projectRoot,
        keepRenderedOutput: true,
        renderBundle: async () => rendered,
        execFile: async (command: string, args: string[]) => {
          const result = await execFileAsync(command, args, {
            cwd: projectRoot,
            maxBuffer: 20 * 1024 * 1024,
          });
          const commandIndex = args.indexOf("--command");
          const isValidation =
            commandIndex !== -1 &&
            args[commandIndex + 1].includes("candidate_match_count");
          if (isValidation && !activatedByPeer) {
            activatedByPeer = true;
            await runWrangler([
              "d1",
              "execute",
              "ntu-room-finder",
              "--local",
              "--persist-to",
              persistTo,
              "--file",
              join(rendered.outputDirectory, "999-activate.sql"),
            ]);
          }
          return result;
        },
      },
    );

    expect(activatedByPeer).toBe(true);
    expect(published.datasetId).toBe(candidate.datasetId);
    expect(
      await queryDatabase(
        persistTo,
        `SELECT a.value AS active_id, d.state, d.content_sha256
         FROM app_state AS a
         JOIN dataset_versions AS d ON d.dataset_id = a.value
         WHERE a.key = 'active_dataset_id'`,
      ),
    ).toEqual([
      {
        active_id: candidate.datasetId,
        state: "active",
        content_sha256: candidate.hash,
      },
    ]);
  });

  it("rejects retained versions and dataset-ID hash mismatches", async () => {
    const root = await tempRoot();
    const persistTo = join(root, "state");
    const retained = await writeBundle(join(root, "retained"), {
      acadsem: "retained;1",
    });
    await prepareDatabase(persistTo);
    await runWrangler([
      "d1",
      "execute",
      "ntu-room-finder",
      "--local",
      "--persist-to",
      persistTo,
      "--command",
      `INSERT INTO dataset_versions (
        dataset_id, acadsem, state, source_timestamp, content_sha256, manifest_json, created_at
      ) VALUES ('${retained.datasetId}', 'retained;1', 'retained', '2026-09-10T00:00:00Z', '${retained.hash}', '{}', '2026-09-10T00:00:00Z')`,
    ]);
    await expect(publish(retained.bundle, persistTo)).rejects.toMatchObject({
      stderr: expect.stringMatching(/retained/i),
    });

    const mismatchRoot = await tempRoot();
    const mismatchState = join(mismatchRoot, "state");
    const mismatch = await writeBundle(mismatchRoot, { acadsem: "mismatch;1" });
    await prepareDatabase(mismatchState);
    await runWrangler([
      "d1",
      "execute",
      "ntu-room-finder",
      "--local",
      "--persist-to",
      mismatchState,
      "--command",
      `INSERT INTO dataset_versions (
        dataset_id, acadsem, state, source_timestamp, content_sha256, manifest_json, created_at
      ) VALUES ('${mismatch.datasetId}', 'mismatch;1', 'candidate', '2026-09-10T00:00:00Z', '${"0".repeat(64)}', '{}', '2026-09-10T00:00:00Z')`,
    ]);
    await expect(publish(mismatch.bundle, mismatchState)).rejects.toMatchObject(
      {
        stderr: expect.stringMatching(/hash mismatch/i),
      },
    );

    const collisionRoot = await tempRoot();
    const collisionState = join(collisionRoot, "state");
    const collision = await writeBundle(collisionRoot, {
      acadsem: "collision;1",
    });
    await prepareDatabase(collisionState);
    await runWrangler([
      "d1",
      "execute",
      "ntu-room-finder",
      "--local",
      "--persist-to",
      collisionState,
      "--command",
      `INSERT INTO dataset_versions (
        dataset_id, acadsem, state, source_timestamp, content_sha256, manifest_json, created_at
      ) VALUES ('other-dataset', 'collision;1', 'candidate', '2026-09-10T00:00:00Z', '${collision.hash}', '{}', '2026-09-10T00:00:00Z')`,
    ]);
    await expect(
      publish(collision.bundle, collisionState),
    ).rejects.toMatchObject({
      stderr: expect.stringMatching(/content-hash collision/i),
    });
  });
});
