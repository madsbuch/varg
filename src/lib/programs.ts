/**
 * Programs: every workout in the Hunt, kept in the training database beside
 * the sessions (AppData.programs, the Rust store's `programs` table). The
 * ones that used to ship built in were moved there once
 * (src/db/first-programs.ts); from then on only Mímir writes programs, and
 * it can edit any of them (Spec: MIM-5, MIM-6).
 *
 * Every program passes `templateProblems` before it is saved, and again
 * before it starts, against the exercises it may use (`usableExercises`).
 *
 * React code reads them from AppData. Code outside React that looks a
 * template up by id (music, voice lines) reads the copy the AppProvider
 * keeps here, set before the first render and after every change.
 */
import type { AppData, Exercise, SavedProgram, Template } from "../types";

/** A program Mímir creates gets an id starting with this. Ids never change once given. */
export const PROGRAM_PREFIX = "mimir-";

let loaded: readonly SavedProgram[] = [];
let loadedExercises: readonly Exercise[] = [];

export function setLoadedPrograms(programs: readonly SavedProgram[]): void {
  loaded = programs;
}

/** Every exercise on the phone, the ones Mímir created included, for code outside React (voice lines). */
export function setLoadedExercises(exercises: readonly Exercise[]): void {
  loadedExercises = exercises;
}

export function allExercises(): readonly Exercise[] {
  return loadedExercises;
}

/** The given programs' templates. A fresh array the caller may sort. */
export function templatesWith(programs: readonly SavedProgram[]): Template[] {
  return programs.map((p) => p.template);
}

/** Every program. Outside React; in React use `templatesWith(data.programs)`. */
export function allTemplates(): Template[] {
  return templatesWith(loaded);
}

export function templateById(id: string | undefined): Template | undefined {
  if (id === undefined) return undefined;
  return loaded.find((p) => p.id === id)?.template;
}

/**
 * The exercises a program may use: current ones with their own animation,
 * the built-ins and those Mímir created with an animation of its own.
 */
export function usableExercises(exercises: readonly Exercise[]): Exercise[] {
  return exercises.filter((e) => e.deprecated !== true && (e.builtIn || e.guide !== undefined));
}

/** Save a new program, or replace the one with the same id. A one-off lives on the calendar only. */
export function withProgram(data: AppData, template: Template, savedAt: string, oneOff = false): AppData {
  const rest = data.programs.filter((p) => p.id !== template.id);
  return { ...data, programs: [...rest, oneOff ? { id: template.id, template, savedAt, oneOff: true } : { id: template.id, template, savedAt }] };
}

export function withoutProgram(data: AppData, id: string): AppData {
  return { ...data, programs: data.programs.filter((p) => p.id !== id) };
}
