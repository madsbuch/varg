/** Skipan (.spec/dial, .spec/skipan.json): its sections and the values they follow. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { SEARCH_SECTIONS, searchSections, SECTIONS, WIDE_SETTINGS } from "../src/lib/settings-sections";
import { parseJsonAs } from "../src/lib/schema";
import { PROFESSION } from "../src/lib/mimir";
import { must } from "./must";

const SPEC = join(import.meta.dir, "..", ".spec");
const Values = z.object({ values: z.array(z.object({ id: z.string(), value: z.unknown() })).optional() });
function value(file: string, id: string): unknown {
  const item = parseJsonAs(Values, readFileSync(join(SPEC, file), "utf8"));
  if (!item.ok) throw new Error(item.problems.join("; "));
  return must(item.value.values?.find((v) => v.id === id)).value;
}

describe("Skipan", () => {
  // Spec: SKP-3
  test("the wide layout starts at skipan.wide", () => {
    expect(`${WIDE_SETTINGS}px`).toBe(z.string().parse(value("skipan.json", "skipan.wide")));
  });

  // Spec: dial.SEC-11
  test("search follows dial.search-sections, and finds a section by the settings in it", () => {
    expect(SEARCH_SECTIONS).toBe(z.number().parse(value("dial/sections.json", "dial.search-sections")));
    expect(searchSections("")).toHaveLength(SECTIONS.length);
    expect(searchSections("kie")).toEqual([{ id: "music", matched: "kie.ai key" }]);
    expect(searchSections("reading documents").map((r) => r.id)).toEqual(["mimir"]);
    expect(searchSections("copy log").map((r) => r.id)).toEqual(["diagnostics"]);
    expect(searchSections("nothing like this")).toEqual([]);
  });

  // Spec: dial.SEC-2, dial.SEC-5, dial.SEC-9
  test("sections are named, addressed once each, the general ones first", () => {
    expect(SECTIONS.map((x) => x.id).indexOf("general")).toBe(0);
    expect(new Set(SECTIONS.map((s) => s.id)).size).toBe(SECTIONS.length);
    for (const s of SECTIONS) expect(s.name.trim()).not.toBe("");
    // Counsel's section is named after the profession.
    expect(SECTIONS.find((s) => s.id === "mimir")?.name).toBe(PROFESSION);
  });
});
