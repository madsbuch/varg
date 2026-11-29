/**
 * The workouts that used to ship built in, frozen as data the day programs
 * became the owner's (Spec: MIM-5). The Rust store puts them into the
 * programs table once, by migration (2026-11-29-000000_first_programs,
 * generated from this JSON by scripts/first-programs.ts); the browser
 * backend does the same with this copy. Never edited: programs change on
 * the phone, through Mímir.
 */
import { z } from "zod";
import first from "./first-programs.json";
import type { Template } from "../types";
import { mustParse, TemplateSchema } from "../lib/schema";

export function firstPrograms(): Template[] {
  return mustParse(z.array(TemplateSchema), first, "first-programs");
}
