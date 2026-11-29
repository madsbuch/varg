/**
 * The training thesis (.spec/thesis.json): the principles the owner's
 * training follows, written by Mímir with the owner and editable by hand.
 * Every edit is a new version; the newest is the one followed. Mímir
 * reads it in full in every chat and plans by it. Pure functions of the
 * data, so the Lore and Mímir change it the same way.
 */
// Spec: THS-1, THS-2
import type { AppData, ThesisVersion } from "../types";

/** The longest thesis kept: a page, not a book. Spec: thesis.max-length */
export const THESIS_LENGTH = 8000;
/** The longest title. */
const TITLE_LENGTH = 80;

/** The thesis followed now: the newest version. */
export function currentThesis(data: AppData): ThesisVersion | undefined {
  const all = thesisVersions(data);
  return all[all.length - 1];
}

/** Versions, oldest first, numbered from 1. */
export function thesisVersions(data: AppData): (ThesisVersion & { n: number })[] {
  return [...data.thesis]
    .sort((a, b) => a.writtenAt.localeCompare(b.writtenAt) || a.id.localeCompare(b.id))
    .map((v, i) => ({ ...v, n: i + 1 }));
}

export interface ThesisDraft {
  title: string;
  body: string;
  reason?: string | undefined;
}

/**
 * The data with a new version of the thesis, or why not. Nothing changes
 * when the draft says what the current version already says.
 */
// Spec: THS-2
export function withThesis(
  data: AppData,
  draft: ThesisDraft,
  by: ThesisVersion["editedBy"],
  id: string,
  now: string,
): { data: AppData; version: ThesisVersion; unchanged: boolean } | { problem: string } {
  const title = draft.title.trim();
  const body = draft.body.trim();
  if (title === "") return { problem: "The thesis needs a title" };
  if (title.length > TITLE_LENGTH) return { problem: `Title is ${title.length} characters; at most ${TITLE_LENGTH}` };
  if (body === "") return { problem: "The thesis is empty" };
  if (body.length > THESIS_LENGTH) return { problem: `The thesis is ${body.length} characters; at most ${THESIS_LENGTH}: make it tighter` };
  const now_ = currentThesis(data);
  if (now_?.title === title && now_.body === body) return { data, version: now_, unchanged: true };
  const reason = draft.reason?.trim();
  const version: ThesisVersion = { id, writtenAt: now, editedBy: by, title, body, ...(reason ? { reason } : {}) };
  return { data: { ...data, thesis: [...data.thesis, version] }, version, unchanged: false };
}
