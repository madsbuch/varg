/**
 * The programs that used to ship built in, frozen as data
 * (src/db/first-programs.json), and the migration that puts them into every
 * phone's programs table once (Spec: MIM-5). Run with `bun scripts/first-programs.ts`
 * to write the migration from the JSON; scripts/first-programs.test.ts fails
 * when the two differ. Neither is edited by hand once shipped: programs
 * change on the phone, through Mímir.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parseJsonAs, TemplateSchema } from "../src/lib/schema";
import type { Template } from "../src/types";

export const ROOT = join(import.meta.dir, "..");
export const JSON_PATH = join(ROOT, "src/db/first-programs.json");
export const SQL_PATH = join(ROOT, "src-tauri/store/migrations/2026-11-29-000000_first_programs/up.sql");
export const SAVED_AT = "2026-11-29T00:00:00.000Z";

export function readFirstPrograms(): Template[] {
  const parsed = parseJsonAs(z.array(TemplateSchema), readFileSync(JSON_PATH, "utf8"), "first-programs");
  if (!parsed.ok) throw new Error(parsed.problems.join("; "));
  return parsed.value;
}

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

export function migrationSql(programs: readonly Template[]): string {
  const rows = programs.map((t) => `INSERT OR IGNORE INTO programs (id, template, saved_at) VALUES (${quote(t.id)}, ${quote(JSON.stringify(t))}, ${quote(SAVED_AT)});`);
  return [
    "-- The workouts that used to ship built in become the owner's programs,",
    "-- once: from here on Mímir edits them like any other, and a deleted one",
    "-- stays deleted. Generated from src/db/first-programs.json by",
    "-- scripts/first-programs.ts; never edit it by hand.",
    ...rows,
    "",
  ].join("\n");
}

if (import.meta.main) {
  writeFileSync(SQL_PATH, migrationSql(readFirstPrograms()));
  console.log(`wrote ${SQL_PATH}`);
}
