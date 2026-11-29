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
  { id: "general", name: "General", sub: "Theme", settings: ["Theme", "Light", "Dark", "Follow the phone"] },
  { id: "music", name: "Music", sub: "Default music · kie.ai key", settings: ["Default music", "Song set", "Own track", "kie.ai key"] },
  { id: "voice", name: "Voice", sub: "Spoken cues", settings: ["Spoken cues", "Yoga voice", "Workout voice"] },
  { id: "mimir", name: "Mímir", sub: "OpenRouter key · model", settings: ["OpenRouter key", "Model", "Reading documents", "Memories"] },
  { id: "garmin", name: "Garmin", sub: "Watch, FTP, readiness", settings: ["Personal API key", "Sync now", "FTP from Garmin", "Zones from Garmin"] },
  { id: "heart-rate", name: "Heart rate", sub: "Strap · zones", settings: ["Strap", "Find heart rate", "Heart-rate zones", "Max HR"] },
  { id: "cycling", name: "Cycling", sub: "FTP · bike", settings: ["FTP", "Bike", "Smart trainer"] },
  { id: "gps", name: "GPS", sub: "Runs", settings: ["GPS", "Location"] },
  { id: "diagnostics", name: "Diagnostics", sub: "What the app noted · build", settings: ["Log", "Copy all", "Clear", "Build", "Version"] },
] as const;

/**
 * The sections a search finds, each with the setting it matched (Spec:
 * dial.SEC-11): every word must be in the section's name, description or
 * one of its settings.
 */
export function searchSections(query: string): { id: SectionId; matched: string | undefined }[] {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w !== "");
  if (words.length === 0) return SECTIONS.map((s) => ({ id: s.id, matched: undefined }));
  return SECTIONS.flatMap((s) => {
    const hay = [s.name, s.sub, ...s.settings].join(" ").toLowerCase();
    if (!words.every((w) => hay.includes(w))) return [];
    const matched = s.settings.find((x) => words.some((w) => x.toLowerCase().includes(w)));
    return [{ id: s.id, matched }];
  });
}

export type SectionId = (typeof SECTIONS)[number]["id"];

/** The narrowest window that keeps the list beside the open section, in px. Spec: skipan.wide */
export const WIDE_SETTINGS = 900;

/** Above this many sections, the settings can be searched. Spec: dial.search-sections */
export const SEARCH_SECTIONS = 8;

/** Whether the settings carry a search: more sections than dial.search-sections (Spec: dial.SEC-11). */
const sectionCount: number = SECTIONS.length;
export const SEARCHABLE: boolean = sectionCount > SEARCH_SECTIONS;
