import type { ReactNode } from "react";
import { IconGear } from "./icons";
import { closeSettings, openSettings } from "../lib/nav";

/**
 * Every screen's header, one design: an optional back button, the eyebrow
 * and a one-line title, the screen's own buttons, then the settings gear,
 * and the rune band under the whole row. Den, Hunt, Mímir, Saga, the Lore's
 * pages and Skipan all use it, so the title sits at the same height and
 * size and the gear never moves. Varg's one entry to Skipan is this gear
 * in the top-right corner of every screen, not a tab (Spec: SKP-1).
 */
// Spec: SKP-1
export function ScreenHeader({ eyebrow, title, leading, children, settings = "entry" }: {
  eyebrow: string;
  title: ReactNode;
  /** A back button, before the text. */
  leading?: ReactNode;
  /** The screen's own buttons, before the gear. */
  children?: ReactNode;
  /** "current" on Skipan itself (the gear highlighted, closing it). */
  settings?: "entry" | "current";
}) {
  return (
    <header className="screen-header">
      {leading}
      <div className="screen-header-text">
        <div className="eyebrow">{eyebrow}</div>
        <h2 className="screen-title">{title}</h2>
      </div>
      {children}
      <SettingsGear current={settings === "current"} />
    </header>
  );
}

/** The header's back button, the same size as its other buttons. */
export function BackButton({ onBack, label = "Back" }: { onBack: () => void; label?: string }) {
  return (
    <button className="head-btn" aria-label={label} onClick={onBack}>
      <span aria-hidden className="head-back">‹</span>
    </button>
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
      className={`head-btn gear-entry ${current ? "on" : ""}`}
      aria-label={current ? "Close settings" : "Settings"}
      aria-current={current ? "page" : undefined}
      onClick={() => { if (current) closeSettings(); else openSettings(null); }}
    >
      <IconGear />
    </button>
  );
}
