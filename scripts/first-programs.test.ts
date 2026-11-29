/** The first programs: the migration is generated from the JSON, and both hold valid programs. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { migrationSql, readFirstPrograms, SQL_PATH } from "./first-programs";
import { firstPrograms } from "../src/db/first-programs";
import { seedExercises } from "../src/lib/seed";
import { templateProblems } from "../src/lib/template-check";

// Spec: MIM-5
describe("the first programs", () => {
  test("the Rust migration inserts exactly the browser's copy", () => {
    expect(readFileSync(SQL_PATH, "utf8")).toBe(migrationSql(readFirstPrograms()));
    expect(firstPrograms()).toEqual(readFirstPrograms());
  });

  test("every one keeps the template rules, with an id of its own", () => {
    const programs = firstPrograms();
    expect(new Set(programs.map((p) => p.id)).size).toBe(programs.length);
    for (const p of programs) expect(templateProblems(p, seedExercises())).toEqual([]);
  });
});
