/**
 * Skipan's sections (the shared part Dial, .spec/dial): one level deep,
 * in a fixed order, each with an address of its own, so anything that finds
 * something not set up can open its section (`openSettings` in nav.ts).
 * A part adds a section by adding an entry here and its view in
 * views/Settings.tsx; the others don't change.
 */
// Spec: dial.SEC-4, dial.SEC-5, dial.SEC-9

/** In order: the app's general settings first, then its features and parts. */
export const SECTIONS = [
  { id: "general", name: "General", sub: "Theme" },
  { id: "music", name: "Music", sub: "Default music · kie.ai key" },
  { id: "voice", name: "Voice", sub: "Spoken cues" },
  { id: "mimir", name: "Mímir", sub: "OpenRouter key · model" },
  { id: "garmin", name: "Garmin", sub: "Watch, FTP, readiness" },
  { id: "heart-rate", name: "Heart rate", sub: "Strap · zones" },
  { id: "cycling", name: "Cycling", sub: "FTP · bike" },
  { id: "gps", name: "GPS", sub: "Runs" },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];

/** The narrowest window that keeps the list beside the open section, in px. Spec: skipan.wide */
export const WIDE_SETTINGS = 900;

/** Above this many sections, the settings can be searched. Spec: dial.search-sections */
export const SEARCH_SECTIONS = 8;
