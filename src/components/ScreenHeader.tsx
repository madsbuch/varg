import type { ReactNode } from "react";
import { IconGear } from "./icons";
import { closeSettings, openSettings } from "../lib/nav";

/**
 * A tab's header: its name on the left, the settings entry on the right.
 * Varg's one entry to Skipan is this gear in the top-right corner of every
 * screen the tabs lead to, not a tab (Spec: SKP-1).
 */
// Spec: SKP-1
export function ScreenHeader({ eyebrow, title, children }: { eyebrow: string; title: ReactNode; children?: ReactNode }) {
  return (
    <header className="screen-header">
      <div className="screen-header-text">
        <div className="eyebrow">{eyebrow}</div>
        <h2 className="screen-title">{title}</h2>
      </div>
      {children}
      <SettingsGear />
    </header>
  );
}

/**
 * The settings entry. On Skipan itself it shows as the current place, and a
 * tap leaves for where Skipan was opened from (Spec: dial.ENT-6, dial.ENT-7).
 */
// Spec: dial.ENT-6
export function SettingsGear({ current = false }: { current?: boolean }) {
  return (
    <button
      className={`gear-entry ${current ? "on" : ""}`}
      aria-label={current ? "Close settings" : "Settings"}
      aria-current={current ? "page" : undefined}
      onClick={() => { if (current) closeSettings(); else openSettings(null); }}
    >
      <IconGear />
    </button>
  );
}
