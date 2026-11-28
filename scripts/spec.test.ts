/**
 * Varg's spec (.spec, the spec format of madsbuch/better-github): it agrees
 * with itself as far as a test can tell, its imported shared parts are the
 * copies their commits name, and the code cites only ids the spec has.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { z } from "zod";
import { parseJsonAs } from "../src/lib/schema";

const ROOT = join(import.meta.dir, "..");
const SPEC = join(ROOT, ".spec");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const Ref = z.string();
const Entry = z.object({ id: z.string(), related: z.array(Ref).optional(), requirements: z.array(Ref).optional(), deprecation: z.object({ replacedBy: z.array(Ref).optional() }).optional() });
const Item = z.object({
  title: z.string(),
  related: z.array(Ref).optional(),
  stories: z.array(Entry).optional(),
  requirements: z.array(Entry).optional(),
  values: z.array(Entry).optional(),
  imports: z
    .array(
      z.object({
        id: z.string(),
        at: z.string(),
        from: z.string(),
        commit: z.string(),
        tree: z.string(),
        values: z.array(z.object({ id: z.string(), value: z.unknown(), reason: z.string().min(1) })).optional(),
        waived: z.array(z.object({ ref: z.string(), reason: z.string().min(1) })).optional(),
      }),
    )
    .optional(),
});

const items = new Map<string, z.infer<typeof Item>>();
for (const path of walk(SPEC).filter((p) => p.endsWith(".json"))) {
  const rel = relative(SPEC, path).replace(/\.json$/, "");
  const id = rel === "index" ? "" : rel.replace(/\/index$/, "");
  const parsed = parseJsonAs(Item, readFileSync(path, "utf8"), rel);
  if (!parsed.ok) throw new Error(parsed.problems.join("; "));
  items.set(id, parsed.value);
}
const entries = [...items.values()].flatMap((i) => [...(i.stories ?? []), ...(i.requirements ?? []), ...(i.values ?? [])]);
const ids = new Set(entries.map((e) => e.id));
const root = items.get("");

/** Git's id for a folder as it is on disk, as spec-repo's import.mjs computes it. */
function treeId(folder: string): string {
  const scratch = mkdtempSync(join(tmpdir(), "spec-tree-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(scratch, "index") };
  try {
    execFileSync("git", ["add", "--all", "--force", "--", folder], { cwd: ROOT, env });
    return execFileSync("git", ["write-tree", `--prefix=${folder}/`], { cwd: ROOT, env, encoding: "utf8" }).trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

describe("the spec", () => {
  test("no id is used twice", () => {
    const all = entries.map((e) => e.id);
    expect(all.filter((id, i) => all.indexOf(id) !== i)).toEqual([]);
  });

  test("every reference resolves", () => {
    const missing: string[] = [];
    const resolves = (ref: string) => {
      const [item, entry] = ref.split("#");
      if (entry === undefined) return items.has(ref);
      return (item === "" || item === undefined || items.has(item)) && ids.has(entry.replace(/@\d+$/, ""));
    };
    for (const [path, item] of items) {
      for (const ref of item.related ?? []) if (!resolves(ref)) missing.push(`${path}: ${ref}`);
      for (const e of [...(item.stories ?? []), ...(item.requirements ?? []), ...(item.values ?? [])]) {
        for (const ref of [...(e.related ?? []), ...(e.requirements ?? []), ...(e.deprecation?.replacedBy ?? [])]) {
          if (!resolves(ref)) missing.push(`${path}#${e.id}: ${ref}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  test("imported parts are unchanged copies, and what Varg sets differently names the part's own values", () => {
    for (const imp of root?.imports ?? []) {
      expect(treeId(`.spec/${imp.at}`)).toBe(imp.tree);
      for (const v of imp.values ?? []) expect(ids.has(v.id)).toBe(true);
      for (const w of imp.waived ?? []) expect(w.ref.startsWith(imp.at) || w.ref.startsWith(`#${imp.id}.`)).toBe(true);
    }
  });

  test("the code cites only ids the spec has, none of them waived", () => {
    const waived = new Set((root?.imports ?? []).flatMap((i) => (i.waived ?? []).map((w) => w.ref.replace(/^#/, ""))));
    const bad: string[] = [];
    const files = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "scripts")), ...walk(join(ROOT, "src-tauri", "store", "src")), ...walk(join(ROOT, "src-tauri", "store", "migrations"))];
    for (const file of files.filter((f) => /\.(ts|tsx|rs|sql)$/.test(f))) {
      for (const m of readFileSync(file, "utf8").matchAll(/Spec: ([^\n*]+)/g)) {
        const cited = (m[1] ?? "").split(/,\s*|\s+to\s+/).map((s) => s.trim().replace(/[).]+$/, "")).filter((s) => /^[\w.-]+-\d+$|^[a-z]+\.[A-Z]+-\d+$/.test(s));
        for (const id of cited) if (!ids.has(id) || waived.has(id)) bad.push(`${relative(ROOT, file)}: ${id}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
