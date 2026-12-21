// Publishes a bundle into an ephemeral Miniflare D1 database with the same SQL
// that production publication runs. Used by local benchmarks and invariant
// checks; it never connects to production.
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Miniflare } from "miniflare";

export const root = resolve(import.meta.dirname, "..");

export async function openPublishedDataset(
  bundle,
  worker = "export default { fetch: () => new Response(null, { status: 404 }) };",
) {
  const runtime = new Miniflare({
    workers: [
      {
        config: {
          name: "local-dataset",
          type: "worker",
          compatibilityDate: "2026-09-09",
          manifest: {
            mainModule: "index.js",
            modules: { "index.js": { type: "esm", contents: worker } },
          },
          env: { DB: { type: "d1", id: "local-dataset" } },
        },
      },
    ],
  });
  const db = await runtime.getD1Database("DB");
  for (const file of (await readdir(join(root, "migrations"))).sort()) {
    const sql = await readFile(join(root, "migrations", file), "utf8");
    for (const statement of sql.replace(/--.*$/gm, "").split(";")) {
      if (statement.trim()) await db.prepare(statement).run();
    }
  }

  const scratch = await mkdtemp(join(tmpdir(), "ntu-room-finder-sql-"));
  // The renderer refuses to write into an existing directory.
  const output = join(scratch, "sql");
  try {
    execFileSync(process.execPath, [
      join(root, "scripts/render-d1-sql.mjs"),
      "--bundle",
      resolve(bundle),
      "--output",
      output,
    ]);
    const files = (await readdir(output)).sort();
    const rendered = new Map();
    for (const file of files) {
      rendered.set(file, await readFile(join(output, file), "utf8"));
    }
    const sql = async (file) => rendered.get(file);
    for (const file of files.filter((name) => !/^9\d\d-/.test(name))) {
      await db.prepare(await sql(file)).run();
    }
    const validation = await db.prepare(await sql("900-validate.sql")).first();
    const activation = [];
    for (const statement of (await sql("999-activate.sql")).split(/;\n\n/)) {
      activation.push(await db.prepare(statement).all());
    }
    const manifest = JSON.parse(
      await readFile(join(resolve(bundle), "manifest.json"), "utf8"),
    );
    return {
      runtime,
      db,
      manifest,
      rendered,
      validation,
      active: activation.at(-1).results[0],
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
