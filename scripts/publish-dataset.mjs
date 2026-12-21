#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { renderBundle } from "./render-d1-sql.mjs";

const execFileAsync = promisify(execFile);
const ID_RE = /^[A-Za-z0-9._-]+$/;
const SHA_RE = /^[a-f0-9]{64}$/;
const countKeys = [
  "calendar_days",
  "venues",
  "venue_aliases",
  "class_meetings",
  "occupancy_blocks",
  "occupancy_sources",
];
const integrityKeys = [
  "foreign_key_violations",
  "calendar_integrity_violations",
  "venue_integrity_violations",
  "alias_integrity_violations",
  "class_integrity_violations",
  "occupancy_integrity_violations",
  "source_integrity_violations",
  "sourceless_blocks",
];

export function parsePublishArgs(argv) {
  const values = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--local" || arg === "--remote" || arg === "--no-activate") {
      if (values.has(arg)) throw new Error(`Duplicate argument: ${arg}`);
      values.set(arg, true);
      continue;
    }
    if (!["--bundle", "--database", "--persist-to"].includes(arg)) {
      throw new Error(`Unknown argument: ${arg}`);
    }
    if (values.has(arg)) throw new Error(`Duplicate argument: ${arg}`);
    const value = argv[++i];
    if (!value || value.startsWith("--"))
      throw new Error(`${arg} requires a value`);
    values.set(arg, value);
  }
  if (!values.has("--bundle"))
    throw new Error("Missing required argument: --bundle");
  if (!values.has("--database"))
    throw new Error("Missing required argument: --database");
  const local = values.has("--local");
  const remote = values.has("--remote");
  if (local === remote)
    throw new Error("Select exactly one of --local or --remote");
  if (remote && values.has("--persist-to"))
    throw new Error("--persist-to cannot be used with --remote");
  return {
    bundle: values.get("--bundle"),
    database: values.get("--database"),
    local,
    remote,
    mode: local ? "--local" : "--remote",
    persistTo: values.get("--persist-to"),
    activate: !values.has("--no-activate"),
  };
}

function stripJsonc(text) {
  let out = "";
  let string = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (string) {
      out += c;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') string = false;
    } else if (c === '"') {
      string = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") out += "\n";
        i += 1;
      }
      i += 1;
    } else out += c;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

async function rejectRemoteSentinel(database, projectDir) {
  let config;
  try {
    config = JSON.parse(
      stripJsonc(await readFile(resolve(projectDir, "wrangler.jsonc"), "utf8")),
    );
  } catch (error) {
    throw new Error(`Cannot inspect Wrangler configuration: ${error.message}`);
  }
  const bindings = Array.isArray(config.d1_databases)
    ? config.d1_databases
    : [];
  const matches = bindings.filter(
    (b) =>
      b &&
      typeof b === "object" &&
      (b.database_name === database || b.binding === database),
  );
  if (matches.length === 0)
    throw new Error(`Database ${database} is not configured in wrangler.jsonc`);
  if (matches.some((b) => b.database_id === "local-dev")) {
    throw new Error(
      `Refusing remote publication: database ${database} still uses the local-dev database_id sentinel`,
    );
  }
}

function quote(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function attemptPredicate(publicationAttemptId) {
  return publicationAttemptId == null
    ? "publication_attempt_id IS NULL"
    : `publication_attempt_id = ${quote(publicationAttemptId)}`;
}

function parseJson(stdout, purpose) {
  let parsed;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    throw new Error(`Wrangler returned invalid JSON during ${purpose}`);
  }
  const envelopes = Array.isArray(parsed) ? parsed : [parsed];
  if (
    !envelopes.length ||
    envelopes.some((x) => !x || x.success !== true || !Array.isArray(x.results))
  ) {
    throw new Error(
      `Wrangler returned an unsuccessful or malformed JSON result during ${purpose}`,
    );
  }
  return envelopes;
}

function validateResult(envelopes, rendered) {
  if (envelopes.length !== 1 || envelopes[0].results.length !== 1) {
    throw new Error(
      "Publication validation did not return exactly one result row",
    );
  }
  const row = envelopes[0].results[0];
  if (row.dataset_row_count !== 1 || row.candidate_match_count !== 1) {
    throw new Error(
      "Publication validation rejected the candidate state, hash, or metadata",
    );
  }
  for (const key of countKeys) {
    if (
      row[`expected_${key}`] !== rendered.counts[key] ||
      row[`${key}_count`] !== rendered.counts[key]
    ) {
      throw new Error(
        `Publication validation count mismatch for ${key}: expected ${rendered.counts[key]}, got ${String(row[`${key}_count`])}`,
      );
    }
  }
  for (const key of integrityKeys) {
    if (row[key] !== 0)
      throw new Error(
        `Publication validation failed ${key}: ${String(row[key])}`,
      );
  }
}

function wrapCommandError(error, purpose) {
  if (!(error instanceof Error))
    return new Error(`Wrangler failed during ${purpose}`);
  const diagnostic =
    typeof error.stderr === "string" && error.stderr.trim()
      ? error.stderr.trim()
      : typeof error.stdout === "string" && error.stdout.trim()
        ? error.stdout.trim()
        : error.message;
  const code = error.code === undefined ? "" : ` (exit ${error.code})`;
  const signal = error.signal ? ` (signal ${error.signal})` : "";
  return new Error(
    `Wrangler failed during ${purpose}${code}${signal}: ${diagnostic}`,
  );
}

function importFilesInOrder(files) {
  return files
    .map((filename) => {
      const match = /^(\d{3})-.*\.sql$/.exec(filename);
      return match
        ? { filename, sequence: Number.parseInt(match[1], 10) }
        : null;
    })
    .filter((file) => file && file.sequence >= 0 && file.sequence <= 899)
    .sort(
      (left, right) =>
        left.sequence - right.sequence ||
        left.filename.localeCompare(right.filename),
    )
    .map((file) => file.filename);
}

export async function publishDataset(options, dependencies = {}) {
  const projectDir =
    dependencies.projectDirectory ??
    resolve(fileURLToPath(new URL("..", import.meta.url)));
  if (options.remote) await rejectRemoteSentinel(options.database, projectDir);
  const publicationAttemptId =
    dependencies.publicationAttemptId ?? randomUUID();
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(publicationAttemptId)) {
    throw new Error("Publication attempt ID is unsafe");
  }
  const rendered = await (dependencies.renderBundle ?? renderBundle)(
    options.bundle,
    undefined,
    { publicationAttemptId },
  );
  if (!ID_RE.test(rendered.datasetId) || !SHA_RE.test(rendered.contentSha256)) {
    throw new Error("Renderer produced an unsafe dataset identity");
  }
  const runner = dependencies.execFile ?? execFileAsync;
  const base = ["d1", "execute", options.database, options.mode];
  if (options.local && options.persistTo)
    base.push("--persist-to", resolve(options.persistTo));
  let ownsCandidate = false;

  async function wrangler(extra, purpose) {
    try {
      return await runner("npx", ["wrangler", ...base, ...extra], {
        cwd: projectDir,
        maxBuffer: 20 * 1024 * 1024,
      });
    } catch (error) {
      throw wrapCommandError(error, purpose);
    }
  }
  async function jsonCommand(sql, purpose) {
    return parseJson(
      (await wrangler(["--json", "--command", sql], purpose)).stdout,
      purpose,
    );
  }
  async function validate() {
    const sql = (
      await readFile(
        resolve(rendered.outputDirectory, "900-validate.sql"),
        "utf8",
      )
    ).replace(/^--[^\r\n]*(?:\r?\n|$)/, "");
    const result = await wrangler(
      ["--json", "--command", sql],
      "publication validation",
    );
    validateResult(
      parseJson(result.stdout, "publication validation"),
      rendered,
    );
  }
  async function preserveFailure(primary) {
    if (!ownsCandidate) return primary;
    try {
      await wrangler(
        [
          "--command",
          `UPDATE dataset_versions SET state = 'failed' WHERE dataset_id = ${quote(rendered.datasetId)} AND content_sha256 = ${quote(rendered.contentSha256)} AND state = 'candidate' AND publication_attempt_id = ${quote(publicationAttemptId)}`,
        ],
        "recording failed candidate state",
      );
      return primary;
    } catch (secondary) {
      return new Error(
        `${primary.message}\nAdditionally failed to record candidate state: ${secondary.message}`,
        { cause: primary },
      );
    }
  }

  try {
    const preflight = (
      await jsonCommand(
        `SELECT dataset_id, state, content_sha256, publication_attempt_id FROM dataset_versions WHERE dataset_id = ${quote(rendered.datasetId)} OR content_sha256 = ${quote(rendered.contentSha256)} ORDER BY dataset_id`,
        "dataset preflight",
      )
    )[0].results;
    const same = preflight.find((row) => row.dataset_id === rendered.datasetId);
    const collision = preflight.find(
      (row) =>
        row.content_sha256 === rendered.contentSha256 &&
        row.dataset_id !== rendered.datasetId,
    );
    if (collision)
      throw new Error(
        `Content-hash collision with existing dataset ${collision.dataset_id}`,
      );
    if (same && same.content_sha256 !== rendered.contentSha256)
      throw new Error(`Dataset ID hash mismatch for ${rendered.datasetId}`);
    if (same?.state === "active") {
      process.stdout.write(
        `Dataset ${rendered.datasetId} is already active; no-op.\n`,
      );
      return { ...rendered, noOp: true };
    }
    if (same?.state === "retained")
      throw new Error(
        `Dataset ${rendered.datasetId} is retained and cannot be republished`,
      );
    if (same && !["candidate", "failed"].includes(same.state))
      throw new Error(
        `Dataset ${rendered.datasetId} has unsupported state ${String(same.state)}`,
      );

    let resumed = false;
    if (same?.state === "candidate") {
      if (same.publication_attempt_id === publicationAttemptId) {
        ownsCandidate = true;
      }
      try {
        await validate();
        resumed = true;
        process.stdout.write(
          `Resuming intact candidate ${rendered.datasetId}.\n`,
        );
      } catch (error) {
        if (/Wrangler failed/.test(error.message)) throw error;
        const removed = (
          await jsonCommand(
            `DELETE FROM dataset_versions WHERE dataset_id = ${quote(rendered.datasetId)} AND content_sha256 = ${quote(rendered.contentSha256)} AND state = 'candidate' AND ${attemptPredicate(same.publication_attempt_id)} RETURNING dataset_id`,
            "removing incomplete candidate",
          )
        )[0].results;
        if (removed.length !== 1) {
          throw new Error(
            `Dataset ${rendered.datasetId} changed during incomplete-candidate takeover`,
          );
        }
        ownsCandidate = false;
      }
    } else if (same?.state === "failed") {
      await wrangler(
        [
          "--command",
          `DELETE FROM dataset_versions WHERE dataset_id = ${quote(rendered.datasetId)} AND content_sha256 = ${quote(rendered.contentSha256)} AND state = 'failed'`,
        ],
        "removing failed candidate",
      );
    }

    if (!resumed) {
      for (const filename of importFilesInOrder(rendered.files)) {
        await wrangler(
          ["--file", resolve(rendered.outputDirectory, filename)],
          `importing ${filename}`,
        );
        if (filename === "000-dataset.sql") ownsCandidate = true;
      }
      await validate();
    }
    ownsCandidate = false;
    if (options.activate === false) {
      process.stdout.write(
        `Candidate dataset staged without activation: ${rendered.datasetId}\n`,
      );
      return { ...rendered, noOp: false, staged: true };
    }
    await wrangler(
      ["--file", resolve(rendered.outputDirectory, "999-activate.sql")],
      "activating candidate",
    );
    const rows = (
      await jsonCommand(
        "SELECT a.value AS active_dataset_id, d.state, d.content_sha256 FROM app_state AS a LEFT JOIN dataset_versions AS d ON d.dataset_id = a.value WHERE a.key = 'active_dataset_id'",
        "verifying activation",
      )
    )[0].results;
    if (
      rows.length !== 1 ||
      rows[0].active_dataset_id !== rendered.datasetId ||
      rows[0].state !== "active" ||
      rows[0].content_sha256 !== rendered.contentSha256
    ) {
      throw new Error(
        "Activation verification did not confirm the active dataset pointer and state",
      );
    }
    process.stdout.write(`Active dataset: ${rendered.datasetId}\n`);
    return { ...rendered, noOp: false };
  } catch (error) {
    throw await preserveFailure(
      error instanceof Error ? error : new Error(String(error)),
    );
  } finally {
    if (!dependencies.keepRenderedOutput)
      await rm(rendered.outputDirectory, { recursive: true, force: true });
  }
}

async function main() {
  await publishDataset(parsePublishArgs(process.argv.slice(2)));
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
