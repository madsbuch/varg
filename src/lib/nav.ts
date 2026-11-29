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
