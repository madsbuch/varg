/**
 * Places by address, from anywhere: a message that says something isn't set
 * up opens the setting itself (Spec: dial.SEC-9, dial.US-3). App registers
 * the handler; until it has, opening does nothing.
 */
import type { SectionId } from "./settings-sections";

let handler: ((section: SectionId | null) => void) | null = null;

export function setSettingsOpener(fn: ((section: SectionId | null) => void) | null): void {
  handler = fn;
}

/** Open Skipan at a section, or at its list (null). */
export function openSettings(section: SectionId | null = null): void {
  handler?.(section);
}

let closer: (() => void) | null = null;

export function setSettingsCloser(fn: (() => void) | null): void {
  closer = fn;
}

/** Leave Skipan for where it was opened from (Spec: dial.ENT-7). */
export function closeSettings(): void {
  closer?.();
}

/** A page in the Saga's Lore beyond the music library: the thesis and the documents. */
export type LoreRoute =
  | { page: "thesis" }
  | { page: "thesis-version"; id: string }
  | { page: "documents" }
  | { page: "document"; id: string };

let loreRequest: LoreRoute | null = null;

/** Open the Lore at a page the next time it shows (Mímir's open, a chat card). */
export function requestLore(route: LoreRoute): void {
  loreRequest = route;
}

/** The page asked for, once: the Lore takes it when it mounts. */
export function takeLoreRequest(): LoreRoute | null {
  const r = loreRequest;
  loreRequest = null;
  return r;
}
