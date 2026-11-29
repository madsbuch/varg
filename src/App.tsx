import { useCallback, useEffect, useRef, useState } from "react";
import { resumeDocuments } from "./lib/documents";
import { useApp } from "./lib/app-context";
import { useKvFailure, useUnreadableSettings } from "./lib/kv";
import { importWebViewAudio, useAudioImportProblem } from "./lib/blobs";
import { installBackButton, useBackHandler } from "./lib/back";
import { ensureAllTracks } from "./lib/music";
import { ensureSongLoops } from "./lib/song-loops";
import { ensureVoiceClips } from "./lib/voice-clips";
import { syncGarmin } from "./lib/garmin";
import { scrollContentTop } from "./lib/scroll";
import Home from "./views/Home";
import Train from "./views/Train";
import Settings from "./views/Settings";
import Mimir from "./views/Mimir";
import { setSettingsCloser, setSettingsOpener } from "./lib/nav";
import type { SectionId } from "./lib/settings-sections";
import History, { type SagaView } from "./views/History";
import {
  IconDumbbell,
  IconFlag,
  IconHome,
  IconScroll,
  IconWell,
  Mark,
} from "./components/icons";

export type Tab =
  | "home"
  | "train"
  | "history"
  | "mimir"
  | "settings";

/**
 * The places, in the bottom bar (down the side on a wide window). The Saga
 * holds the lore too; the settings are not a tab but the gear in every
 * screen's header (Spec: SKP-1).
 */
// Spec: SKP-4
const TABS: { id: Exclude<Tab, "settings">; label: string; Icon: typeof IconHome }[] = [
  { id: "home", label: "Den", Icon: IconHome },
  { id: "train", label: "Hunt", Icon: IconDumbbell },
  // Spec: MIM-1
  { id: "mimir", label: "Mímir", Icon: IconWell },
  { id: "history", label: "Saga", Icon: IconScroll },
];

/**
 * Quit the app. Registering a Back handler suppresses Android's native exit
 * entirely (see lib/back.ts), so once every overlay has declined the press
 * the root has to do the quitting itself. Imported lazily so a plain browser
 * (vite dev) never pays for a Tauri-only module, and guarded because outside
 * Tauri there is no process to exit.
 */
async function exitApp(): Promise<void> {
  try {
    const { exit } = await import("@tauri-apps/plugin-process");
    await exit(0);
  } catch {
    // Not running under Tauri — leave it to the platform.
  }
}

/**
 * The write-through failed and the athlete's latest edits are only in
 * memory. It retries itself with backoff, so this is a status line rather
 * than a modal — but it stays up until a write lands, because a session
 * that looks logged and is not on disk is exactly what gets lost.
 *
 * Lives in the shell, outside the scroll container, so it survives a tab
 * change and cannot be scrolled away.
 */
function SaveFailureBanner() {
  const { saveFailure, loadProblems } = useApp();
  const kvFailure = useKvFailure();
  const unreadable = useUnreadableSettings();
  const audioProblem = useAudioImportProblem();
  const [dismissed, setDismissed] = useState(false);
  return (
    <>
      {saveFailure && (
        <div className="save-failure">
          <div className="persist-error" role="status">
            <IconFlag />
            <div style={{ flex: 1, minWidth: 0 }}>
              Not saved, retrying
              <div style={{ fontWeight: 400, wordBreak: "break-word" }}>
                {saveFailure.message}
                {saveFailure.attempts > 1 && ` · ${saveFailure.attempts} attempts`}
              </div>
            </div>
            <button className="btn ghost sm" onClick={saveFailure.retry}>
              Retry
            </button>
          </div>
        </div>
      )}
      {kvFailure && (
        <div className="save-failure">
          <div className="persist-error" role="status">
            <IconFlag />
            <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{kvFailure} · retrying</div>
          </div>
        </div>
      )}
      {audioProblem !== null && (
        <div className="save-failure">
          <div className="persist-error" role="status">
            <IconFlag />
            <div style={{ flex: 1, minWidth: 0 }}>
              Cached audio not moved · composing paused
              <div style={{ fontWeight: 400, wordBreak: "break-word" }}>{audioProblem}</div>
            </div>
            <button className="btn ghost sm" onClick={() => { void importWebViewAudio(); }}>
              Retry
            </button>
          </div>
        </div>
      )}
      {unreadable.size > 0 && (
        <div className="save-failure">
          <div className="persist-error" role="status">
            <IconFlag />
            <div style={{ flex: 1, minWidth: 0 }}>
              Setting unreadable · default used
              <div style={{ fontWeight: 400, wordBreak: "break-word" }}>
                {[...unreadable].map(([k, why]) => `${k}: ${why}`).join(" · ")}
              </div>
            </div>
          </div>
        </div>
      )}
      {loadProblems.length > 0 && !dismissed && (
        <div className="save-failure">
          <div className="persist-error" role="status">
            <IconFlag />
            <div style={{ flex: 1, minWidth: 0 }}>
              {loadProblems.length} stored {loadProblems.length === 1 ? "row" : "rows"} unreadable
              <div style={{ fontWeight: 400, wordBreak: "break-word" }}>{loadProblems.slice(0, 3).join(" · ")}</div>
            </div>
            <button className="btn ghost sm" onClick={() => { setDismissed(true); }}>
              OK
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export default function App() {
  const [tab, setTab] = useState<Tab>("home");
  // Which half of the Saga is showing. Lives here so the Den can open the
  // records directly, and so the choice survives a trip to another tab.
  const [sagaView, setSagaView] = useState<SagaView>("sessions");
  // A workout Mímir pointed at: the Hunt opens on its details.
  const [huntOpen, setHuntOpen] = useState<string | null>(null);
  // Skipan's open section; null is its list (or, on a wide window, the first section).
  const [settingsSection, setSettingsSection] = useState<SectionId | null>(null);
  // Where the owner was when Skipan opened: Back from Skipan returns there (Spec: dial.ENT-7).
  const [beforeSettings, setBeforeSettings] = useState<{ tab: Tab; sagaView: SagaView; huntOpen: string | null } | null>(null);
  const place = useRef({ tab, sagaView, huntOpen });
  useEffect(() => {
    place.current = { tab, sagaView, huntOpen };
  }, [tab, sagaView, huntOpen]);

  const go = useCallback((t: Tab) => {
    const from = place.current;
    if (t === "settings" && from.tab !== "settings") setBeforeSettings(from);
    if (t !== "settings") {
      setBeforeSettings(null);
      setSettingsSection(null);
    }
    setTab(t);
  }, []);
  const goto = useCallback((t: Tab, view?: SagaView) => {
    if (view) setSagaView(view);
    setHuntOpen(null);
    go(t);
  }, [go]);
  const openWorkout = useCallback((id: string) => {
    setHuntOpen(id);
    go("train");
  }, [go]);
  // Spec: dial.SEC-9
  const openSettings = useCallback((section: SectionId | null) => {
    setSettingsSection(section);
    go("settings");
  }, [go]);
  useEffect(() => {
    setSettingsOpener(openSettings);
    return () => { setSettingsOpener(null); };
  }, [openSettings]);

  // ⌘, on a Mac and Ctrl+, elsewhere open the settings (Spec: dial.ENT-5).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "," && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        openSettings(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, [openSettings]);

  // Android Back. The root owns the exit policy because a registered
  // handler suppresses the native one; sheets and the WOD player mount
  // later and therefore sit ABOVE this in the stack, getting first refusal.
  useEffect(() => {
    let dispose: (() => void) | null = null;
    let cancelled = false;
    void installBackButton(() => { void exitApp(); }).then((off) => {
      if (cancelled) off();
      else dispose = off;
    });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, []);

  // Read through a ref so this handler keeps a stable identity: re-running
  // useBackHandler would re-push it to the TOP of the stack, above the
  // sheets it must stay underneath.
  const tabRef = useRef<Tab>("home");
  const beforeRef = useRef(beforeSettings);
  useEffect(() => {
    tabRef.current = tab;
    beforeRef.current = beforeSettings;
  }, [tab, beforeSettings]);

  // Leaving Skipan goes back to where it was opened from (Spec: dial.ENT-7).
  const leaveSettings = useCallback((): boolean => {
    const before = beforeRef.current;
    if (tabRef.current !== "settings") return false;
    setSettingsSection(null);
    setBeforeSettings(null);
    if (before) {
      setSagaView(before.sagaView);
      setHuntOpen(before.huntOpen);
      setTab(before.tab);
    } else {
      setTab("home");
    }
    return true;
  }, []);
  useEffect(() => {
    setSettingsCloser(() => { leaveSettings(); });
    return () => { setSettingsCloser(null); };
  }, [leaveSettings]);

  const onBack = useCallback(() => {
    if (leaveSettings()) return true;
    if (tabRef.current === "home") return false; // nothing left — exit.
    setTab("home");
    return true;
  }, [leaveSettings]);
  // Bottom of the stack: sheets and the player mount later but must always
  // get first refusal, and React runs a child's effects before its parent's.
  useBackHandler(true, onBack, true);

  // Compose any missing workout tracks in the background (no-op without
  // an API key; every finished track is cached for good) — and resume
  // whenever the app returns to the foreground: Android freezes the
  // WebView in standby, but submitted tracks keep composing on Suno's
  // servers, so a foreground pass picks up whatever finished meanwhile.
  // Spoken lines are generated on open, once a voice is set up, and again
  // whenever the programs or exercises change: a program or an exercise
  // Mímir just saved gets its cues in the owner's chosen voices (yoga or
  // workout) and its own track at once, not the phone's voice until the
  // next launch (Spec: MIM-15). A failure surfaces where it matters: the
  // Settings count and the player's "phone voice for N lines" note.
  const { data, update } = useApp();
  const programs = data.programs;
  const exercises = data.exercises;
  const firstPass = useRef(true);
  useEffect(() => {
    // After the provider has handed the new programs to the code outside React.
    const id = setTimeout(() => {
      ensureVoiceClips().catch(() => undefined);
      if (!firstPass.current) void ensureAllTracks();
      firstPass.current = false;
    }, 1500);
    return () => { clearTimeout(id); };
  }, [programs, exercises]);

  useEffect(() => {
    // Songs get their loop found by the beat model once composed: those on
    // the phone now, then any the composer brings in.
    const tracks = () => { void ensureSongLoops().then(() => ensureAllTracks()).then(() => ensureSongLoops()); };
    tracks();
    // Garmin too (no-op without a key, throttled to every 15 minutes):
    // readiness is about this morning, so it refreshes on every return.
    void syncGarmin();
    const resume = () => {
      if (document.visibilityState !== "visible") return;
      tracks();
      void syncGarmin();
    };
    document.addEventListener("visibilitychange", resume);
    return () => {
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);

  // Documents whose reading was cut short (a relaunch, going off screen)
  // are read again whenever Varg is on screen (Spec: DOC-4).
  const documents = data.documents;
  const [onScreen, setOnScreen] = useState(0);
  useEffect(() => {
    const back = () => { if (document.visibilityState === "visible") setOnScreen((n) => n + 1); };
    document.addEventListener("visibilitychange", back);
    return () => { document.removeEventListener("visibilitychange", back); };
  }, []);
  useEffect(() => { resumeDocuments(documents, update); }, [documents, update, onScreen]);

  // Every tab starts at the top — scroll position must not leak between
  // screens sharing the one scroll container.
  useEffect(() => {
    scrollContentTop();
  }, [tab]);

  return (
    <div className="app">
      <SaveFailureBanner />

      <main id="content" className="content">
        {tab === "home" && <Home goto={goto} openWorkout={openWorkout} />}
        {tab === "train" && <Train openId={huntOpen} />}
        {tab === "mimir" && <Mimir goto={goto} openWorkout={openWorkout} />}
        {tab === "history" && <History view={sagaView} setView={setSagaView} />}
        {/* The settings are a place, where the others open, with the tab bar kept (Spec: dial.ENT-8). */}
        {tab === "settings" && <Settings section={settingsSection} open={setSettingsSection} />}
      </main>

      <nav className="tabbar" aria-label="Main navigation">
        <div className="nav-brand" aria-label="Varg">
          <Mark />
          <span>Varg</span>
        </div>
        <div className="inner">
          {TABS.map(({ id, label, Icon }) => (
            <button
              key={id}
              className={`tab ${tab === id ? "active" : ""}`}
              aria-current={tab === id ? "page" : undefined}
              onClick={() => {
                setHuntOpen(null);
                go(id);
              }}
            >
              <Icon />
              {label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}
