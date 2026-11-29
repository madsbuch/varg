import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  DEFAULT_MODEL as DEFAULT_SUNO_MODEL,
  SUNO_MODELS,
  ensureAllTracks,
  loadMusicSettings,
  onEnsureStatus,
  saveMusicSettings,
  type EnsureStatus,
} from "../lib/music";
import { DefaultMusicSetting, PageHead } from "./Music";
import { ScreenHeader } from "../components/ScreenHeader";
import { kieCredits } from "../lib/kie";
import { SEARCHABLE, searchSections, SECTIONS, WIDE_SETTINGS, type SectionId } from "../lib/settings-sections";
import { useBackHandler } from "../lib/back";
import { scrollContentTop } from "../lib/scroll";
import type { VoiceRole } from "../lib/wod";
import { loadFtp, saveFtp, targetWatts } from "../lib/ride";
import { loadBike, saveBike } from "../lib/bike";
import { BikePicker } from "../components/BikeConnect";
import { StrapPicker } from "../components/HeartRate";
import { disconnectStrap, HR_ZONE_NAMES, hrZonesProblem, loadHrZones, loadStrap, saveHrZones, saveStrap, stopHrService, zonesFromMax } from "../lib/hr";
import type { HrZones } from "../lib/hr";
import { gpsAvailable, loadGpsEnabled, requestGpsPermission, saveGpsEnabled } from "../lib/gps";
import {
  VOICE_MODELS,
  DEFAULT_VOICE_MODEL,
  isGemini,
  previewLine,
  voicesFor,
  allVoiceLines,
  voiceIdFor,
  countReady,
  ensureVoiceClips,
  loadVoiceSettings,
  onVoiceProgress,
  previewUrl,
  saveVoiceSettings,
} from "../lib/voice-clips";
import { ConfirmSheet, Field, Segmented } from "../components/ui";
import { loadTheme, saveTheme, type ThemeChoice } from "../lib/theme";
import { loadGarminKey, saveGarminKey, setFollowFtp, setFollowZones, syncGarmin, useGarmin } from "../lib/garmin";
import { defaultZones } from "../lib/garmin-days";
import { formProblems } from "../lib/form-now";
import { formatDate, formatRelative, parseWhole } from "../lib/units";
import { IconCheck, IconTrash } from "../components/icons";
import { clearDiagnostics, diagnostics, diagnosticsText, type DiagnosticEntry } from "../lib/diagnostics";
import { buildLabel } from "../build-info";
import { checkKey, listModels, loadMimirSettings, readingModel, saveMimirSettings, searchModels } from "../lib/openrouter";
import type { ModelInfo } from "../lib/openrouter";
import { errorText } from "../lib/http";
import { openSettings } from "../lib/nav";
import { useApp } from "../lib/app-context";
import { MAX_MEMORIES, withoutMemory } from "../lib/mimir";
import type { Memory } from "../types";

/**
 * Skipan: Varg's settings, the shared part Dial (.spec/dial) with Varg's
 * names (.spec/skipan.json). A list of sections, one level deep, each a page
 * with an address of its own (settings-sections.ts). On a narrow window the
 * settings open on the list and a section opens in its place, Back leading
 * to the list; on a wide one the list stays beside the open section.
 */
// Spec: dial.SEC-1, dial.SEC-2, dial.SEC-3, dial.SEC-6, dial.SEC-7, dial.SEC-8, SKP-3
// Every control here is a native button, input or select, so all of it works from the keyboard (Spec: dial.CHG-7).
export default function Settings({ section, open }: { section: SectionId | null; open: (s: SectionId | null) => void }) {
  const wide = useWide();
  const shown: SectionId | null = section ?? (wide ? "general" : null);
  useBackHandler(!wide && section !== null, useCallback(() => { open(null); return true; }, [open]));
  useEffect(() => { scrollContentTop(); }, [shown]);
  const current = SECTIONS.find((s) => s.id === shown);
  const [query, setQuery] = useState("");
  // Spec: dial.SEC-11
  const found = searchSections(query);
  const matched = new Map(found.map((f) => [f.id, f.matched]));

  const list = (
    <nav className="settings-list" aria-label="Settings sections">
      {SEARCHABLE && (
        <input type="search" className="settings-search" placeholder="Search settings" value={query} onChange={(e) => { setQuery(e.target.value); }} />
      )}
      {SECTIONS.filter((s) => matched.has(s.id)).map((s) => (
        <button
          key={s.id}
          className={`list-item ${wide && shown === s.id ? "on" : ""}`}
          aria-current={wide && shown === s.id ? "page" : undefined}
          onClick={() => { open(s.id); }}
        >
          <div>
            <div className="title">{s.name}</div>
            <div className="sub">{matched.get(s.id) ?? s.sub}</div>
          </div>
          {!wide && <span className="chip">›</span>}
        </button>
      ))}
      {found.length === 0 && <div className="muted" style={{ padding: "8px 2px" }}>No setting matches</div>}
      {/* Spec: dial.SEC-10 */}
      <div className="faint settings-foot">Varg {__VARG_VERSION__} · build {__VARG_BUILD__}</div>
    </nav>
  );
  const page = shown === null ? null : <SectionPage id={shown} />;

  if (wide) {
    return (
      <div className="screen settings-screen settings-wide">
        <ScreenHeader eyebrow="Skipan · Old Norse for order" title="Settings" settings="current" />
        <div className="settings-split">
          {list}
          <section aria-label={current?.name}>
            <div className="section-label" style={{ marginTop: 0 }}>{current?.name}</div>
            {page}
          </section>
        </div>
      </div>
    );
  }
  if (shown === null || current === undefined) {
    return (
      <div className="screen settings-screen">
        <ScreenHeader eyebrow="Skipan · Old Norse for order" title="Settings" settings="current" />
        {list}
      </div>
    );
  }
  return (
    <div className="screen settings-screen">
      <PageHead eyebrow="Skipan" title={current.name} onBack={() => { open(null); }} settings="current" />
      {page}
    </div>
  );
}

/** One section's settings. */
function SectionPage({ id }: { id: SectionId }) {
  switch (id) {
    case "general": return <ThemeSetting />;
    case "music": return <><DefaultMusicSetting /><KieSetting /></>;
    case "voice": return <VoiceSetting />;
    case "mimir": return <><MimirSetting /><MemoriesSetting /></>;
    case "garmin": return <GarminSetting />;
    case "heart-rate": return <HeartRateSetting />;
    case "cycling": return <CyclingSetting />;
    case "gps": return <GpsSetting />;
    case "diagnostics": return <DiagnosticsSetting />;
  }
}

const wideQuery = `(min-width: ${WIDE_SETTINGS}px)`;
function subscribeWide(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  const mq = window.matchMedia(wideQuery);
  mq.addEventListener("change", onChange);
  return () => { mq.removeEventListener("change", onChange); };
}
function isWide(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(wideQuery).matches;
}
function useWide(): boolean {
  return useSyncExternalStore(subscribeWide, isWide);
}

/**
 * kie.ai: one key for the Suno tracks and the spoken cues. The key is saved
 * explicitly and checked with kie.ai (its credits); the model applies at once.
 */
// Spec: dial.CHG-2, dial.CHG-3, dial.CHG-6
function KieSetting() {
  const [saved, setSaved] = useState(loadMusicSettings);
  const [key, setKey] = useState(saved.apiKey);
  const [check, setCheck] = useState<{ state: "checking" } | { state: "ok"; credits: number } | { state: "bad"; why: string } | null>(null);
  const [status, setStatus] = useState<EnsureStatus | null>(null);
  useEffect(() => onEnsureStatus(setStatus), []);
  const keyDirty = key.trim() !== saved.apiKey.trim();

  const verify = (apiKey: string) => {
    setCheck({ state: "checking" });
    kieCredits(apiKey.trim())
      .then((credits) => { setCheck({ state: "ok", credits }); })
      .catch((e: unknown) => { setCheck({ state: "bad", why: errorText(e) }); });
  };
  const saveKey = () => {
    saveMusicSettings({ ...loadMusicSettings(), apiKey: key.trim() });
    setSaved(loadMusicSettings());
    if (key.trim() === "") {
      setCheck(null);
      return;
    }
    verify(key);
    void ensureAllTracks();
    ensureVoiceClips().catch(() => undefined);
  };
  const setModel = (model: string) => {
    saveMusicSettings({ ...loadMusicSettings(), model });
    setSaved(loadMusicSettings());
  };

  return (
    <>
      <div className="section-label">kie.ai: music &amp; voice</div>
      <div className="card">
        <div className="muted" style={{ fontSize: 13, marginBottom: 10 }}>
          One key pays for the Suno tracks and the spoken cues. Generated once, kept on this device.
        </div>
        <Field label="kie.ai API key">
          <input
            spellCheck={false}
            autoComplete="off"
            value={key}
            placeholder="Your kie.ai API key"
            onChange={(e) => { setKey(e.target.value); setCheck(null); }}
          />
        </Field>
        <div className="btn-row">
          <button className="btn primary" disabled={!keyDirty} onClick={saveKey}>Save key</button>
          <button className="btn ghost" disabled={saved.apiKey === "" || keyDirty || check?.state === "checking"} onClick={() => { verify(saved.apiKey); }}>
            Check key
          </button>
        </div>
        {check?.state === "checking" && <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>Checking…</div>}
        {check?.state === "ok" && <div style={{ color: "var(--accent)", fontSize: 13, marginTop: 8 }}>Key accepted · {check.credits} credits</div>}
        {check?.state === "bad" && <div style={{ color: "var(--danger)", fontSize: 13, marginTop: 8 }}>{check.why}</div>}
        <Field label="Suno model">
          <select value={saved.model} onChange={(e) => { setModel(e.target.value); }}>
            {SUNO_MODELS.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </Field>
        {saved.model !== DEFAULT_SUNO_MODEL && (
          <button className="link faint" style={{ fontSize: 12 }} onClick={() => { setModel(DEFAULT_SUNO_MODEL); }}>Back to default ({DEFAULT_SUNO_MODEL})</button>
        )}
        <div className="muted" style={{ fontSize: 13, margin: "8px 0 10px" }}>
          Tracks compose on kie.ai's servers: lock the phone or leave the app, finished tracks are picked up next time.
        </div>
        <button className="btn" disabled={saved.apiKey === "" || status?.running === true} onClick={() => { void ensureAllTracks(); }}>
          {status?.running ? `Composing ${status.ready}/${status.total}` : "Compose what's missing"}
        </button>
        {status?.error && <div style={{ color: "var(--danger)", fontSize: 13, marginTop: 8 }}>{status.error}</div>}
      </div>
    </>
  );
}

/**
 * Mímir, the trainer: the owner's OpenRouter key and the model it thinks with
 * (Spec: counsel.SET-1 to counsel.SET-6). The list is OpenRouter's own,
 * complete, so new models show up without a release; one that cannot call
 * tools is marked, since Mímir works through tools.
 */
type KeyCheck = { state: "checking" } | { state: "ok"; label: string | undefined } | { state: "bad"; why: string };

/**
 * What Mímir remembers about the owner, shared by every chat. Each can be
 * deleted here, last in the section and only once confirmed: deleting is the
 * one thing in it that loses something.
 */
// Spec: MIM-12, dial.CHG-5
function MemoriesSetting() {
  const { data, update } = useApp();
  const [deleting, setDeleting] = useState<Memory | null>(null);
  const memories = data.mimir.memories;
  return (
    <>
      <div className="section-label">Memories · {memories.length}/{MAX_MEMORIES}</div>
      <div className="card">
        {memories.length === 0 && <div className="muted" style={{ fontSize: 13 }}>None yet · ask Mímir to remember something</div>}
        {memories.map((m) => (
          <div key={m.id} className="row" style={{ alignItems: "center", gap: 8, padding: "6px 0" }}>
            <div style={{ flex: 1, minWidth: 0, fontSize: 14, wordBreak: "break-word" }}>
              {m.text}
              <div className="faint" style={{ fontSize: 11 }}>{m.createdAt.slice(0, 10)}</div>
            </div>
            <button className="btn ghost sm" style={{ width: "auto" }} aria-label={`Delete memory: ${m.text}`} onClick={() => { setDeleting(m); }}>
              <IconTrash />
            </button>
          </div>
        ))}
      </div>
      {deleting && (
        <ConfirmSheet
          title="Delete memory?"
          message={`Mímir forgets "${deleting.text}" in every chat.`}
          confirmLabel="Delete"
          onConfirm={() => { update((d) => withoutMemory(d, deleting.id)); }}
          onClose={() => { setDeleting(null); }}
        />
      )}
    </>
  );
}

// Spec: dial.CHG-3
function MimirSetting() {
  const [saved, setSaved] = useState(loadMimirSettings);
  const [key, setKey] = useState(saved.apiKey);
  const [check, setCheck] = useState<KeyCheck | null>(null);
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const keyDirty = key.trim() !== saved.apiKey;

  // Spec: counsel.SET-2
  const verify = (apiKey: string) => {
    setCheck({ state: "checking" });
    void checkKey(apiKey).then((r) => { setCheck(r.ok ? { state: "ok", label: r.label } : { state: "bad", why: r.why }); });
  };
  const saveKey = () => {
    saveMimirSettings({ ...loadMimirSettings(), apiKey: key });
    setSaved(loadMimirSettings());
    if (key.trim() !== "") verify(key);
    else setCheck(null);
  };
  // The list picks Mímir's model, or the model that reads documents (Spec: DOC-2).
  const [pickFor, setPickFor] = useState<"mimir" | "reading">("mimir");
  const pick = (model: string) => {
    saveMimirSettings(pickFor === "mimir" ? { ...loadMimirSettings(), model } : { ...loadMimirSettings(), readModel: model === saved.model ? "" : model });
    setSaved(loadMimirSettings());
  };
  const reading = readingModel(saved);
  // Spec: counsel.SET-6 (a failed load says why; the chosen model is never touched by it)
  const load = () => {
    setLoading(true);
    setProblem(null);
    listModels()
      .then(setModels)
      .catch((e: unknown) => { setProblem(errorText(e)); })
      .finally(() => { setLoading(false); });
  };
  const shown = useMemo(() => (models ? searchModels(models, query) : []), [models, query]);
  const chosen = models?.find((m) => m.id === saved.model);
  const price = (n: number | undefined) => (n === undefined ? "?" : `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`);

  return (
    <>
      <div className="card">
        <div className="muted" style={{ fontSize: 13, marginBottom: 10 }}>
          Your OpenRouter key, your choice of model.
        </div>
        {/* Spec: counsel.SET-1 */}
        <Field label="OpenRouter API key">
          <input
            spellCheck={false}
            autoComplete="off"
            value={key}
            placeholder="sk-or-…"
            onChange={(e) => { setKey(e.target.value); setCheck(null); }}
          />
        </Field>
        <div className="btn-row">
          <button className="btn primary" disabled={!keyDirty} onClick={saveKey}>Save key</button>
          <button className="btn ghost" disabled={saved.apiKey === "" || keyDirty || check?.state === "checking"} onClick={() => { verify(saved.apiKey); }}>
            Check key
          </button>
        </div>
        {check?.state === "checking" && <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>Checking…</div>}
        {check?.state === "ok" && <div style={{ color: "var(--accent)", fontSize: 13, marginTop: 8 }}>Key accepted{check.label ? ` · ${check.label}` : ""}</div>}
        {check?.state === "bad" && <div style={{ color: "var(--danger)", fontSize: 13, marginTop: 8 }}>{check.why}</div>}

        {/* Spec: counsel.SET-3, counsel.SET-4, counsel.SET-5 */}
        <div className="section-label" style={{ marginTop: 14 }}>Model</div>
        <div style={{ fontSize: 13, marginBottom: 8 }}>
          {saved.model === "" ? (
            <span style={{ color: "var(--danger)" }}>No model chosen</span>
          ) : (
            <>
              <strong>{chosen ? `${chosen.provider} · ${chosen.name}` : saved.model}</strong>
              {chosen && <span className="muted"> · {price(chosen.inPerM)} in · {price(chosen.outPerM)} out per M tokens</span>}
              {chosen && !chosen.tools && <div style={{ color: "var(--danger)" }}>No tool calls · Mímir cannot work</div>}
            </>
          )}
        </div>
        <div className="section-label" style={{ marginTop: 14 }}>Reading documents</div>
        <div style={{ fontSize: 13, marginBottom: 8 }}>
          {reading === "" ? (
            <span style={{ color: "var(--danger)" }}>No model chosen</span>
          ) : (
            <>
              <strong>{saved.readModel ? reading : "Same as Mímir"}</strong>
              {models && !models.find((m) => m.id === reading)?.vision && <div style={{ color: "var(--danger)" }}>Reads no images · photos fail</div>}
            </>
          )}
        </div>
        <button className="btn ghost" disabled={loading} onClick={load}>
          {loading ? "Loading…" : models ? "Reload models" : "Load models"}
        </button>
        {problem && <div style={{ color: "var(--danger)", fontSize: 13, marginTop: 8 }}>Model list · {problem}</div>}
        {models && (
          <>
            <Segmented
              value={pickFor}
              options={[{ value: "mimir", label: "For Mímir" }, { value: "reading", label: "For documents" }]}
              onChange={setPickFor}
            />
            <Field label={`${shown.length} of ${models.length} models`}>
              <input type="search" spellCheck={false} autoComplete="off" value={query} placeholder="Search name or provider" onChange={(e) => { setQuery(e.target.value); }} />
            </Field>
            <div className="model-list" role="listbox" aria-label="Models">
              {shown.map((m) => (
                <button
                  key={m.id}
                  role="option"
                  aria-selected={m.id === (pickFor === "mimir" ? saved.model : reading)}
                  className={`model-row ${m.id === (pickFor === "mimir" ? saved.model : reading) ? "on" : ""}`}
                  onClick={() => { pick(m.id); }}
                >
                  <span className="model-name">{m.name}</span>
                  <span className="muted model-meta">
                    {m.provider} · {price(m.inPerM)} in · {price(m.outPerM)} out /M
                    {pickFor === "mimir" && !m.tools && <span style={{ color: "var(--danger)" }}> · no tools</span>}
                    {pickFor === "reading" && (m.vision ? " · reads images" : <span style={{ color: "var(--danger)" }}> · no images</span>)}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}

/**
 * Garmin Connect through the Personal API key. Everything it pulls is
 * read-only and cached; failures stay on screen in red until a sync works.
 */
// Spec: dial.CHG-3
function GarminSetting() {
  const garmin = useGarmin();
  const [key, setKey] = useState(loadGarminKey);
  const saved = loadGarminKey();
  const dirty = key.trim() !== saved;

  return (
    <>
      <div className="card">
        <div className="muted" style={{ fontSize: 13, marginBottom: 10 }}>
          Create a personal API key in Garmin Connect (Settings, Personal API
          Key) and paste it here. Varg reads your FTP, zones, watch activities
          and their files, and a year of sleep, HRV, resting HR, stress, Body
          Battery, VO2max and weight, for the Saga's Form and Mímir. It never
          writes to Garmin. Keys expire after the period you chose there.
        </div>
        <Field label="Personal API key">
          <input
            spellCheck={false}
            autoComplete="off"
            value={key}
            placeholder="Garmin personal API key"
            onChange={(e) => { setKey(e.target.value); }}
          />
        </Field>
        <div className="btn-row">
          <button
            className="btn primary"
            disabled={!dirty && (!saved || garmin.syncing)}
            onClick={() => {
              if (dirty) saveGarminKey(key);
              void syncGarmin(true);
            }}
          >
            {dirty ? (key.trim() ? "Save & sync" : "Disconnect") : garmin.syncing ? "Syncing…" : "Sync now"}
          </button>
        </div>
        {saved && (
          <div style={{ fontSize: 13, marginTop: 10 }}>
            {garmin.error ? (
              <div style={{ color: "var(--danger)" }}>
                Sync failed: {garmin.error}
                {garmin.lastSync && ` Showing data from ${formatRelative(garmin.lastSync)}.`}
              </div>
            ) : garmin.lastSync ? (
              <div className="muted">
                Synced {formatRelative(garmin.lastSync)} · {garmin.activities.length} activities, {garmin.details.filter((d) => d.problem === undefined).length} read in detail · {garmin.days.length} days{garmin.daysComplete === true ? "" : " · fetching older"}
              </div>
            ) : (
              <div className="muted">{garmin.syncing ? "First sync, fetching a year…" : "Not synced yet."}</div>
            )}
            {garmin.pausedUntil !== undefined && (
              <div style={{ color: "var(--danger)", marginTop: 4 }}>
                Garmin limit · resumes {new Date(garmin.pausedUntil).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
              </div>
            )}
            {garmin.problems && garmin.problems.length > 0 && (
              <div style={{ color: "var(--danger)", marginTop: 4, wordBreak: "break-word" }}>
                {garmin.problems.length} {garmin.problems.length === 1 ? "activity" : "activities"} unreadable · {garmin.problems.slice(0, 2).join(" · ")}
              </div>
            )}
            {formProblems(garmin).filter((p) => p !== garmin.error).map((p) => (
              <div key={p} style={{ color: "var(--danger)", marginTop: 4, wordBreak: "break-word" }}>{p}</div>
            ))}
            {garmin.readiness && garmin.readiness.errors.length > 0 && (
              <div style={{ color: "var(--danger)", marginTop: 4 }}>
                {garmin.readiness.errors.join(" · ")}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}

/** Light, dark, or follow the phone. Applies at once. */
// Spec: dial.CHG-1, dial.CHG-2, dial.CHG-6
function ThemeSetting() {
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  return (
    <>
      <div className="section-label" style={{ marginTop: 0 }}>Theme</div>
      <div className="card">
        <Segmented
          value={theme}
          options={[
            { value: "system", label: "Phone" },
            { value: "light", label: "Day" },
            { value: "dark", label: "Night" },
          ]}
          onChange={(v) => {
            setTheme(v);
            saveTheme(v);
          }}
        />
        <div className="muted" style={{ fontSize: 13, marginTop: 10 }}>
          Phone follows the system setting: light by day, dark when the phone is.
        </div>
        {theme !== "system" && (
          <button className="link faint" style={{ fontSize: 12, marginTop: 6 }} onClick={() => { setTheme("system"); saveTheme("system"); }}>
            Back to default (Phone)
          </button>
        )}
      </div>
    </>
  );
}

/**
 * The voice for spoken cues (Gemini by default), through the shared kie.ai key.
 * Lines are generated once and cached on the device; until they are, the
 * phone's own voice stands in.
 */
function VoiceSetting() {
  const hasKey = loadMusicSettings().apiKey !== "";
  const [settings, setSettings] = useState(loadVoiceSettings);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [ready, setReady] = useState(0);
  const total = useMemo(() => allVoiceLines().length, []);

  const refreshCount = useCallback(() => {
    void countReady().then(setReady).catch(() => undefined);
  }, []);
  useEffect(() => { refreshCount(); }, [refreshCount, settings]);
  // Generation may be started by the key card's Save, or on app open.
  useEffect(() => onVoiceProgress((r) => { setReady(r); }), []);

  const change = (next: typeof settings) => {
    setSettings(next);
    saveVoiceSettings(next);
  };

  const generate = () => {
    saveVoiceSettings(settings);
    setBusy("Generating lines on kie.ai…");
    setProblem(null);
    ensureVoiceClips((r) => { setReady(r); })
      .catch((e: unknown) => { setProblem(errorText(e)); })
      .finally(() => { setBusy(null); refreshCount(); });
  };

  const play = (src: string, revoke = false) => {
    const a = new Audio(src);
    if (revoke) a.onended = () => { URL.revokeObjectURL(src); };
    return a.play();
  };
  const hear = (role: VoiceRole) => {
    setProblem(null);
    if (!isGemini(settings.model)) {
      // ElevenLabs voices have free samples on kie's CDN.
      play(previewUrl(voiceIdFor(settings, role))).catch((e: unknown) => {
        setProblem(`Could not play the sample: ${errorText(e)}`);
      });
      return;
    }
    // Gemini has none: generate a real line (a fraction of a credit).
    setBusy("Speaking a sample on kie.ai…");
    previewLine(settings, role, role === "yoga" ? "Next: Warrior two, left side" : "Next: Push-up")
      .then((blob) => play(URL.createObjectURL(blob), true))
      .catch((e: unknown) => { setProblem(errorText(e)); })
      .finally(() => { setBusy(null); });
  };
  const { voices } = voicesFor(settings.model);

  const picker = (role: VoiceRole, label: string) => (
    <Field label={label}>
      <div className="btn-row">
        <select
          value={voiceIdFor(settings, role)}
          onChange={(e) => {
            change(role === "yoga" ? { ...settings, voiceId: e.target.value } : { ...settings, workoutVoiceId: e.target.value });
          }}
          style={{ flex: 1 }}
        >
          {voices.map((v) => (
            <option key={v.voiceId} value={v.voiceId}>
              {v.name}{v.description ? `: ${v.description}` : ""}
            </option>
          ))}
        </select>
        <button className="btn sm" style={{ width: "auto" }} disabled={busy !== null || (isGemini(settings.model) && !hasKey)} onClick={() => { hear(role); }}>
          Hear
        </button>
      </div>
    </Field>
  );

  return (
    <>
      <div className="section-label" style={{ marginTop: 0 }}>Voice lines · {ready}/{total} ready</div>
      <div className="card">
        <div className="muted" style={{ fontSize: 13, marginBottom: 10 }}>
          The guided workouts name what comes next: each pose in the yoga
          flows, each station in the interval workouts. Two voices: calm for
          yoga, firm for training. Lines not generated yet are read by the
          phone's own voice.
        </div>
        <Field label="Voice model">
          <select
            value={settings.model}
            onChange={(e) => {
              // Each model has its own voices; keep a voice only if it exists there.
              const model = e.target.value;
              const keep = (id: string, role: VoiceRole) => {
                const { voices: vs, fallback } = voicesFor(model, role);
                return vs.some((v) => v.voiceId === id) ? id : fallback;
              };
              change({ model, voiceId: keep(settings.voiceId, "yoga"), workoutVoiceId: keep(settings.workoutVoiceId, "workout") });
            }}
          >
            {VOICE_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </Field>
        {settings.model !== DEFAULT_VOICE_MODEL && (
          <button
            className="link faint"
            style={{ fontSize: 12, marginBottom: 8 }}
            onClick={() => {
              const yoga = voicesFor(DEFAULT_VOICE_MODEL, "yoga").fallback;
              const workout = voicesFor(DEFAULT_VOICE_MODEL, "workout").fallback;
              change({ model: DEFAULT_VOICE_MODEL, voiceId: yoga, workoutVoiceId: workout });
            }}
          >
            Back to default voices
          </button>
        )}
        {picker("yoga", "Yoga voice")}
        {picker("workout", "Workout voice")}
        <button className="btn primary" disabled={!hasKey || busy !== null} onClick={generate}>
          Generate voice lines
        </button>
        {!hasKey && (
          <button className="link" style={{ fontSize: 13, marginTop: 8 }} onClick={() => { openSettings("music"); }}>
            Needs your kie.ai key · Skipan → Music
          </button>
        )}
        {busy && <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>{busy}</div>}
        {problem && <div style={{ color: "var(--danger)", fontSize: 13, marginTop: 8 }}>{problem}</div>}
      </div>
    </>
  );
}

/**
 * Cycling: the FTP every ride's watt targets are computed from, and the
 * paired bike. Pairing scans for bikes advertising FTMS or Cycling Power;
 * the chosen one connects automatically when a ride starts.
 */
// Spec: dial.CHG-1, dial.CHG-4
function CyclingSetting() {
  const garmin = useGarmin();
  const hasGarmin = loadGarminKey() !== "";
  const fromGarmin = hasGarmin && garmin.followFtp && garmin.ftp;
  const [ftpText, setFtpText] = useState(() => loadFtp().toString());
  const [bike, setBike] = useState(loadBike);
  const [changing, setChanging] = useState(false);
  const ftp = parseWhole(ftpText);
  const ftpValid = ftp !== undefined && ftp >= 50 && ftp <= 600;

  return (
    <>
      <div className="card">
        {fromGarmin ? (
          <Field label="FTP (watts)">
            <div className="btn-row">
              <div style={{ flex: 1, alignSelf: "center" }}>
                <strong style={{ fontSize: 20 }}>{garmin.ftp?.watts} W</strong>
                <div className="muted" style={{ fontSize: 13 }}>
                  From Garmin: {garmin.ftp?.activityName}, {formatDate(new Date(garmin.ftp?.rideStart ?? 0).toISOString())}
                </div>
              </div>
              <button
                className="btn sm ghost"
                style={{ width: "auto" }}
                onClick={() => {
                  setFollowFtp(false);
                  setFtpText(loadFtp().toString());
                }}
              >
                Set by hand
              </button>
            </div>
          </Field>
        ) : (
        <Field label="FTP (watts)">
          <input
            inputMode="numeric"
            value={ftpText}
            onChange={(e) => {
              setFtpText(e.target.value);
              const v = parseWhole(e.target.value);
              if (v !== undefined && v >= 50 && v <= 600) saveFtp(v);
            }}
          />
          {hasGarmin && !garmin.followFtp && (
            <button
              className="btn sm ghost"
              style={{ marginTop: 8 }}
              onClick={() => {
                setFollowFtp(true);
                setFtpText(loadFtp().toString());
              }}
            >
              Take FTP from Garmin
            </button>
          )}
        </Field>
        )}
        {fromGarmin === false && hasGarmin && garmin.followFtp && garmin.ftpError && (
          <div style={{ color: "var(--danger)", fontSize: 13, marginBottom: 8 }}>
            No FTP from Garmin: {garmin.ftpError}. Rides use {loadFtp()} W.
          </div>
        )}
        {!fromGarmin && !ftpValid && (
          <div style={{ color: "var(--danger)", fontSize: 13, marginBottom: 8 }}>
            FTP must be a whole number of watts between 50 and 600; rides use {loadFtp()} W until then.
          </div>
        )}
        <div className="muted" style={{ fontSize: 13, marginBottom: 10 }}>
          Every ride target is a share of this.
          {!hasGarmin
            ? " Connect Garmin (Skipan → Garmin) to have it follow your watch, or change it here when your FTP changes."
            : garmin.followFtp
              ? " It follows the FTP on your newest ride on Garmin."
              : " Set by hand: Garmin's FTP is not used."}
          {" "}Zone 2 is
          {fromGarmin || ftpValid
            ? ` ${targetWatts({ label: "Zone 2", ftp: [56, 75], seconds: 1 }, (fromGarmin ? garmin.ftp?.watts : ftp) ?? loadFtp()).join("–")} W.`
            : " 56–75 %."}
        </div>
        <Field label="Bike">
          <div className="btn-row">
            <div style={{ flex: 1, alignSelf: "center" }}>
              {bike ? <strong>{bike.name}</strong> : <span className="muted">No bike paired</span>}
            </div>
            {bike && !changing && (
              <button className="btn sm" style={{ width: "auto" }} onClick={() => { setChanging(true); }}>Change</button>
            )}
            {bike && (
              <button className="btn sm ghost" style={{ width: "auto" }} onClick={() => { saveBike(null); setBike(null); setChanging(false); }}>
                Forget
              </button>
            )}
          </div>
        </Field>
        {(!bike || changing) && (
          <BikePicker onPicked={(b) => { setBike(b); setChanging(false); }} />
        )}
        <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>
          Varg reads power, cadence and kcal straight from the bike. Most
          bikes accept one app at a time, so close Body Bike or Mowl first.
        </div>
      </div>
    </>
  );
}

/**
 * Heart rate: the paired chest strap. Pairing scans for the standard Heart
 * Rate Service; the chosen strap connects whenever a guided workout or a
 * ride starts, and the session is saved with its heart rate.
 */
function HeartRateSetting() {
  const [strap, setStrap] = useState(loadStrap);
  const [changing, setChanging] = useState(false);
  return (
    <>
      <div className="card">
        <Field label="Source">
          <div className="btn-row">
            <div style={{ flex: 1, alignSelf: "center" }}>
              {strap ? <strong>{strap.name}</strong> : <span className="muted">None paired</span>}
            </div>
            {strap && !changing && (
              <button className="btn sm" style={{ width: "auto" }} onClick={() => { setChanging(true); }}>Change</button>
            )}
            {strap && (
              <button className="btn sm ghost" style={{ width: "auto" }} onClick={() => {
                saveStrap(null);
                setStrap(null);
                setChanging(false);
                // Forgotten means released now, not after the idle timeout.
                void stopHrService().catch(() => undefined);
                void disconnectStrap().catch(() => undefined);
              }}>
                Forget
              </button>
            )}
          </div>
        </Field>
        {(!strap || changing) && (
          <StrapPicker onPicked={(s) => { setStrap(s); setChanging(false); }} />
        )}
        <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>Any Bluetooth heart rate: band or watch broadcast</div>
      </div>
      <HrZonesCard />
    </>
  );
}

/**
 * The heart-rate zones rides are steered by. Typed in from Garmin Connect
 * (User Settings → Heart Rate Zones), so Varg's zone 2 is the watch's zone 2
 * and time in zone agrees with Connect afterwards.
 */
// Spec: dial.CHG-4
function HrZonesCard() {
  const garmin = useGarmin();
  const fromGarmin = garmin.followZones && garmin.zones ? defaultZones(garmin.zones) : undefined;
  if (fromGarmin && loadGarminKey() !== "") {
    return (
      <div className="card" style={{ marginTop: 10 }}>
        <strong>Heart-rate zones</strong>
        <div className="muted" style={{ fontSize: 13, margin: "4px 0 10px" }}>From Garmin{fromGarmin.ltHr !== undefined ? ` · LTHR ${fromGarmin.ltHr}` : ""}</div>
        <div className="hr-zones-grid">
          {HR_ZONE_NAMES.map((name, i) => (
            <label key={name}>
              <span>Z{i + 1} {name}</span>
              <input disabled value={fromGarmin.floors[i]} />
            </label>
          ))}
          <label>
            <span>Max HR</span>
            <input disabled value={fromGarmin.max} />
          </label>
        </div>
        <button className="btn sm ghost" style={{ width: "auto", marginTop: 8 }} onClick={() => { setFollowZones(false); }}>
          Type my own
        </button>
      </div>
    );
  }
  return <OwnHrZones canFollow={garmin.zones !== undefined && loadGarminKey() !== ""} />;
}

/** Zones typed by hand: no Garmin, or the owner chose their own. */
function OwnHrZones({ canFollow }: { canFollow: boolean }) {
  const saved = loadHrZones();
  const [text, setText] = useState<string[]>(() =>
    saved ? [...saved.floors, saved.max].map((n) => n.toString()) : ["", "", "", "", "", ""],
  );
  // An empty field reads as 0, which hrZonesProblem refuses with a reason.
  const bpm = (t: string | undefined) => parseWhole(t ?? "") ?? 0;
  const zonesOf = (t: string[]): HrZones => ({
    floors: [bpm(t[0]), bpm(t[1]), bpm(t[2]), bpm(t[3]), bpm(t[4])],
    max: bpm(t[5]),
  });
  const zones = zonesOf(text);
  const empty = text.every((t) => t.trim() === "");
  const problem = empty ? null : hrZonesProblem(zones);
  const set = (i: number, v: string) => {
    const next = text.map((t, k) => (k === i ? v.replace(/[^0-9]/g, "") : t));
    setText(next);
    const z = zonesOf(next);
    if (hrZonesProblem(z) === null) saveHrZones(z);
  };
  const fromMax = () => {
    const max = bpm(text[5]);
    if (max < 100 || max > 230) return;
    const z = zonesFromMax(max);
    setText([...z.floors, z.max].map((n) => n.toString()));
    saveHrZones(z);
  };

  return (
    <div className="card" style={{ marginTop: 10 }}>
      <strong>Heart-rate zones</strong>
      <div className="muted" style={{ fontSize: 13, margin: "4px 0 10px" }}>From Garmin Connect → Heart Rate Zones</div>
      <div className="hr-zones-grid">
        {HR_ZONE_NAMES.map((name, i) => (
          <label key={name}>
            <span>Z{i + 1} {name}</span>
            <input inputMode="numeric" placeholder="from bpm" value={text[i]} onChange={(e) => { set(i, e.target.value); }} />
          </label>
        ))}
        <label>
          <span>Max HR</span>
          <input inputMode="numeric" placeholder="bpm" value={text[5]} onChange={(e) => { set(5, e.target.value); }} />
        </label>
      </div>
      {problem && <div style={{ color: "var(--danger)", fontSize: 13, marginTop: 8 }}>{problem}</div>}
      {empty && <div style={{ color: "var(--danger)", fontSize: 13, marginTop: 8 }}>No zones · HR rides won't start</div>}
      <button className="btn sm ghost" style={{ width: "auto", marginTop: 8 }} disabled={!(bpm(text[5]) >= 100 && bpm(text[5]) <= 230)} onClick={fromMax}>
        Fill from max HR
      </button>
      {canFollow && (
        <button className="btn sm ghost" style={{ width: "auto", marginTop: 8, marginLeft: 8 }} onClick={() => { setFollowZones(true); }}>
          Follow Garmin
        </button>
      )}
    </div>
  );
}

/**
 * The optional GPS for run stages. Turning it on asks for location
 * permission there and then, so a refusal surfaces here — not mid-workout
 * as a run that silently never completes.
 */
// Spec: dial.CHG-2, dial.CHG-4
function GpsSetting() {
  const [on, setOn] = useState(loadGpsEnabled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const available = gpsAvailable();

  const toggle = () => {
    if (on) {
      setOn(false);
      saveGpsEnabled(false);
      setProblem(null);
      return;
    }
    setBusy(true);
    setProblem(null);
    requestGpsPermission()
      .then((state) => {
        if (state === "granted") {
          setOn(true);
          saveGpsEnabled(true);
        } else {
          setProblem(
            "Location permission was not granted, so GPS stays off. Allow location for Varg in Android settings, then try again.",
          );
        }
      })
      .catch((e: unknown) => {
        setProblem(errorText(e));
      })
      .finally(() => { setBusy(false); });
  };

  return (
    <>
      <div className="card">
        <div className="row" style={{ alignItems: "center" }}>
          <div style={{ flex: 1 }}>
            <strong>GPS for runs</strong>
            <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
              In for-time workouts (Murph's runs), measure distance and pace,
              and complete the run stage automatically when you reach the
              distance. Keeps measuring with the phone locked; a
              notification shows while it does, and the phone buzzes when
              the distance is reached.
            </div>
          </div>
          <button
            className={`check ${on ? "on" : ""}`}
            role="switch"
            aria-checked={on}
            aria-label="GPS for runs"
            disabled={!available || busy}
            onClick={toggle}
            style={{ flexShrink: 0 }}
          >
            {on && <IconCheck />}
          </button>
        </div>
        {!available && (
          <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>
            Only available in the Android app.
          </div>
        )}
        {problem && (
          <div style={{ color: "var(--danger)", fontSize: 13, marginTop: 8 }}>{problem}</div>
        )}
      </div>
    </>
  );
}

/** Composer state, loudly: progress while running, red error when broken. */

/** Copies text; where the clipboard is refused, the log stays selectable by hand. */
async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    throw new Error(`Copy refused (${errorText(e)}) · select the text instead`);
  }
}

/**
 * Skipan → Diagnostics (.spec/diagnostics.json, after madsbuch/learn-polish):
 * what the app noted about itself, newest first, in a box that is easy to
 * select; Copy puts it all on the clipboard, the build first, to paste into
 * a message when something seems wrong. It stays on the phone.
 */
// Spec: DIA-3, DIA-4
function DiagnosticsSetting() {
  const [entries, setEntries] = useState<DiagnosticEntry[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const build = buildLabel();
  const load = useCallback(() => {
    diagnostics()
      .then((e) => { setEntries(e); setProblem(null); })
      .catch((e: unknown) => { setEntries([]); setProblem(errorText(e)); });
  }, []);
  useEffect(load, [load]);
  const text = entries === null ? "Loading…" : entries.length === 0 ? "Nothing noted yet." : diagnosticsText(build, entries).split("\n").slice(1).join("\n");
  return (
    <div className="card">
      <div className="muted selectable" style={{ fontSize: 13, marginBottom: 8 }}>{build}</div>
      <pre className="diagnostics-log selectable">{text}</pre>
      {problem && <div style={{ color: "var(--danger)", fontSize: 13, marginTop: 8 }}>{problem}</div>}
      <div className="btn-row" style={{ marginTop: 10 }}>
        <button
          className="btn primary"
          disabled={!entries || entries.length === 0}
          onClick={() => {
            copyText(diagnosticsText(build, entries ?? []))
              .then(() => { setCopied("Copied · paste it into a message"); })
              .catch((e: unknown) => { setCopied(errorText(e)); });
          }}
        >
          Copy all
        </button>
        <button className="btn ghost" onClick={load}>Refresh</button>
        <button className="btn ghost" disabled={!entries || entries.length === 0} onClick={() => { void clearDiagnostics().then(load); }}>Clear</button>
      </div>
      {copied && <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>{copied}</div>}
    </div>
  );
}
