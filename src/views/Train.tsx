import { useEffect, useMemo, useState } from "react";
import { openSettings } from "../lib/nav";
import { SECTIONS, type SectionId } from "../lib/settings-sections";
import type {
  Exercise,
  Level,
  Session,
  SessionEntry,
  Template,
  WorkoutSet,
} from "../types";
import { useApp } from "../lib/app-context";
import {
  deleteSession,
  emptySet,
  entryWithTargets,
  newSession,
  upsertSession,
} from "../lib/store";
import { templatesWith, usableExercises, withoutProgram } from "../lib/programs";
import { libraryPrograms } from "../lib/calendar";
import { ScreenHeader } from "../components/ScreenHeader";
import { templateProblems } from "../lib/template-check";
import { bestPRFor } from "../lib/prs";
import { musicProfileFor } from "../lib/music";
import { scrollContentTop } from "../lib/scroll";
import { BattleTrack } from "../components/BattleTrack";
import { WorkoutDetails } from "../components/WorkoutDetails";
import WodPlayer from "../components/WodPlayer";
import ForTimePlayer from "../components/ForTimePlayer";
import RidePlayer from "../components/RidePlayer";
import { loadHrZones, loadStrap } from "../lib/hr";
import { HrConnectSheet } from "../components/HeartRate";
import { RideConnectSheet } from "../components/BikeConnect";
import { disconnectBike } from "../lib/bike";
import type { RideConfig } from "../lib/ride";
import { bestRide, FREE_RIDE } from "../lib/ride";
import type { WodConfig } from "../lib/wod";
import { configForTemplate } from "../lib/wod";
import type { ForTimeConfig } from "../lib/fortime";
import { bestForTime } from "../lib/fortime";
import { LENGTHS, LEVEL_LABEL, lengthBucket, templateLength } from "../lib/catalog";
import type { LengthId } from "../lib/catalog";
import { loadFavorites, saveFavorites } from "../lib/favorites";
import { unlockAudio } from "../lib/beep";
import { ConfirmSheet, Sheet } from "../components/ui";
import { ExerciseSheet } from "../components/ExerciseSheet";
import { missedTarget, setHasData, targetText } from "../lib/targets";
import {
  IconBook,
  IconChats,
  IconCheck,
  IconClock,
  IconFlag,
  IconPlus,
  IconStar,
  IconTrash,
} from "../components/icons";
import {
  estimate1RM,
  formatSeconds,
  kmFromMeters,
  metersFromKm,
  parseDecimal,
  parseWhole,
  parseTime,
  roundW,
} from "../lib/units";
import { kvGet, kvSet } from "../lib/kv";
import { isGuided, libraryKind, schemeOf, templateExerciseIds } from "../lib/plan";
import type { LibraryKind } from "../lib/plan";

/** A set counts as "filled" when the athlete entered any data for it. */
/** How a template runs when started — the library's filter categories. */
type Kind = LibraryKind;
const kindOf = (t: Template): Kind => libraryKind(t.plan.kind);

type Filter = "all" | "favorites" | Kind;
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "favorites", label: "★ Favorites" },
  { id: "interval", label: "Intervals" },
  { id: "flow", label: "Yoga" },
  { id: "forTime", label: "For time" },
  { id: "ride", label: "Bike" },
  { id: "logged", label: "Logged" },
];
const FILTER_KEY = "varg.hunt.filter.v1";
const LEVEL_KEY = "varg.hunt.level.v1";
const LENGTH_KEY = "varg.hunt.length.v1";

const LEVELS: Level[] = ["beginner", "intermediate", "advanced"];

/** A remembered library choice, or the default when storage has none (or no storage). */
function loadChoice<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = kvGet(key);
    return allowed.find((a) => a === v) ?? fallback;
  } catch {
    return fallback;
  }
}
function saveChoice(key: string, value: string): void {
  try {
    kvSet(key, value);
  } catch {
    // remembered for this session only
  }
}
const loadFilter = () => loadChoice<Filter>(FILTER_KEY, FILTERS.map((f) => f.id), "all");

export default function Train({ openId }: { openId?: string | null }) {
  const { data } = useApp();
  const active = useMemo(
    () => data.sessions.find((s) => !s.finishedAt),
    [data.sessions],
  );

  // Reset scroll when flipping between the library and an active session.
  useEffect(() => {
    scrollContentTop();
  }, [active?.id]);

  if (active) return <ActiveSession key={active.id} session={active} />;
  return <StartScreen openId={openId ?? null} />;
}

/* ----------------------------- Start screen ----------------------------- */

function StartScreen({ openId }: { openId: string | null }) {
  const { data, update } = useApp();
  // Opened from Mímir: straight to that workout's details.
  const [selectedTemplate, setSelectedTemplate] = useState<Template | null>(
    () => templatesWith(data.programs).find((t) => t.id === openId) ?? null,
  );
  const [runningWod, setRunningWod] = useState<WodConfig | null>(null);
  const [runningForTime, setRunningForTime] = useState<ForTimeConfig | null>(null);
  const [runningRide, setRunningRide] = useState<RideConfig | null>(null);
  /** A ride waiting on its connect-the-bike step. */
  const [pendingRide, setPendingRide] = useState<Omit<RideConfig, "withBike" | "withHr"> | null>(null);
  // A guided workout waiting on the strap step, like a ride waits on the bike.
  const [pendingHr, setPendingHr] = useState<{ title: string; start: (withHr: boolean) => void } | null>(null);
  const [withHr, setWithHr] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  // The setting that fixes it, when one does: the sheet opens it (Spec: dial.SEC-9).
  const [startFix, setStartFix] = useState<SectionId | null>(null);
  // Alphabetical, Danish collation so æ/ø/å sort where a Dane expects, and
  // numeric so "Mobility 5" comes before "Mobility 20".
  // Mímir's saved programs sit beside the built-ins and run the same way.
  const programs = data.programs;
  const templates = useMemo(
    // One-offs live on their day, never in the library (Spec: CAL-4).
    () => templatesWith(libraryPrograms(programs)).sort((a, b) => a.name.localeCompare(b.name, "da", { numeric: true })),
    [programs],
  );
  const [favorites, setFavorites] = useState(loadFavorites);
  const [filter, setFilter] = useState<Filter>(loadFilter);
  const [level, setLevel] = useState<Level | "any">(() => loadChoice<Level | "any">(LEVEL_KEY, ["any", ...LEVELS], "any"));
  const [length, setLength] = useState<LengthId | "any">(() =>
    loadChoice<LengthId | "any">(LENGTH_KEY, ["any", ...LENGTHS.map((l) => l.id)], "any"));
  const [query, setQuery] = useState("");

  const toggleFavorite = (id: string) => {
    setFavorites((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      saveFavorites(next);
      return next;
    });
  };
  const chooseFilter = (f: Filter) => {
    setFilter(f);
    saveChoice(FILTER_KEY, f);
  };
  const chooseLevel = (l: Level | "any") => {
    setLevel(l);
    saveChoice(LEVEL_KEY, l);
  };
  const chooseLength = (l: LengthId | "any") => {
    setLength(l);
    saveChoice(LENGTH_KEY, l);
  };

  const q = query.trim().toLowerCase();
  const shown = templates.filter((t) => {
    if (filter === "favorites" && !favorites.has(t.id)) return false;
    if (filter !== "all" && filter !== "favorites" && kindOf(t) !== filter) return false;
    if (level !== "any" && t.level !== level) return false;
    if (length !== "any" && lengthBucket(t) !== length) return false;
    if (!q) return true;
    return [t.name, t.branch, schemeOf(t.plan), t.description].some((x) => x.toLowerCase().includes(q));
  });

  /**
   * With a strap paired, a guided workout starts through the strap step
   * (connect, see the heart rate, start or skip) — the bike's pre-ride
   * pattern. Without one it starts at once. Audio unlocks in the Start tap.
   */
  const withStrapStep = (title: string, start: (withHr: boolean) => void) => {
    if (!loadStrap()) {
      unlockAudio(); // must happen inside the tap gesture
      start(false);
      return;
    }
    setPendingHr({ title, start });
  };

  const startFromTemplate = (templateId: string) => {
    const tpl = templates.find((t) => t.id === templateId);
    if (!tpl) return;
    // A program was checked when Mímir wrote it; check it again in case
    // the rules or the exercises changed since. Never run it wrong.
    {
      const problems = templateProblems(tpl, usableExercises(data.exercises));
      if (problems.length > 0) {
        setStartError(problems.join(" · "));
        return;
      }
    }
    const plan = tpl.plan;
    if (plan.kind === "forTime") {
      // For-time template: stopwatch, stages in order, Done per stage.
      const exById = new Map(data.exercises.map((e) => [e.id, e]));
      const stages = plan.stages;
      const exercises = stages
        .map((st) => exById.get(st.exerciseId))
        .filter((e): e is Exercise => e !== undefined);
      // Same rule as a circuit: never run a workout with a stage missing.
      if (exercises.length !== stages.length) {
        setStartError(
          `${tpl.name} has ${stages.length} stages but only ` +
            `${exercises.length} of their exercises exist on this device. ` +
            `Reinstalling or updating the app restores the built-in exercises.`,
        );
        return;
      }
      const cfg = { title: tpl.name, templateId: tpl.id, program: tpl, stages, exercises };
      setSelectedTemplate(null);
      withStrapStep(tpl.name, (hr) => { setWithHr(hr); setRunningForTime(cfg); });
      return;
    }
    if (plan.kind === "ride") {
      // A ride steered by heart rate cannot run without the zones that
      // define its target or the strap that measures it: refuse with the
      // fix, never ride an unmeasurable block.
      if (plan.segments.some((x) => x.hrZone !== undefined)) {
        if (!loadHrZones()) {
          setStartError("Needs HR zones");
          setStartFix("heart-rate");
          return;
        }
      }
      // Indoor bike: connect the bike first (or skip), then ride.
      setSelectedTemplate(null);
      setPendingRide({
        title: tpl.name,
        templateId: tpl.id,
        program: tpl,
        segments: plan.free === true ? [FREE_RIDE] : plan.segments,
        race: plan.race === true,
        free: plan.free === true,
      });
      return;
    }
    if (isGuided(plan)) {
      // Guided: a circuit, an EMOM or a yoga flow — timing, cues, voice, music.
      const cfg = configForTemplate(tpl, new Map(data.exercises.map((e) => [e.id, e])));
      if (typeof cfg === "string") {
        setStartError(cfg);
        return;
      }
      setSelectedTemplate(null);
      withStrapStep(tpl.name, (hr) => { setWithHr(hr); setRunningWod(cfg); });
      return;
    }
    update((d) => {
      const s = newSession(tpl.name);
      s.templateId = tpl.id;
      s.program = tpl;
      s.note = schemeOf(plan);
      const targets = plan.targets ?? [];
      s.entries = templateExerciseIds(tpl).map((id) => entryWithTargets(id, targets.find((t) => t.exerciseId === id)?.sets));
      return upsertSession(d, s);
    });
  };

  return (
    <div className="screen">
      <ScreenHeader eyebrow="Hunt" title="Workout library" />

      <input
        className="hunt-search"
        type="search"
        placeholder="Search workouts"
        aria-label="Search workouts"
        value={query}
        onChange={(e) => { setQuery(e.target.value); }}
      />
      <div className="filter-row" role="group" aria-label="Filter workouts">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            className={`filter-chip ${filter === f.id ? "on" : ""}`}
            aria-pressed={filter === f.id}
            onClick={() => { chooseFilter(f.id); }}
          >
            {f.label}
          </button>
        ))}
      </div>
      <div className="filter-row tight" role="group" aria-label="Filter by level">
        {(["any", ...LEVELS] as const).map((l) => (
          <button
            key={l}
            className={`filter-chip ${level === l ? "on" : ""}`}
            aria-pressed={level === l}
            onClick={() => { chooseLevel(l); }}
          >
            {l === "any" ? "Any level" : LEVEL_LABEL[l]}
          </button>
        ))}
      </div>
      <div className="filter-row tight" role="group" aria-label="Filter by length">
        {([{ id: "any", label: "Any length" }, ...LENGTHS] as const).map((l) => (
          <button
            key={l.id}
            className={`filter-chip ${length === l.id ? "on" : ""}`}
            aria-pressed={length === l.id}
            onClick={() => { chooseLength(l.id); }}
          >
            {l.label}
          </button>
        ))}
      </div>

      {shown.length === 0 && (
        <p className="muted" style={{ textAlign: "center", marginTop: 24 }}>
          {filter === "favorites" && favorites.size === 0
            ? "No favorites yet. Tap the star on a workout to add it."
            : "No workouts match."}
        </p>
      )}
      <div className="card-grid workout-grid">
        {shown.map((t) => (
          <TemplateCard
            key={t.id}
            t={t}
            favorite={favorites.has(t.id)}
            best={t.plan.kind === "forTime"
              ? bestForTime(data.sessions, t.id, t.plan.stages.length)
              : t.plan.kind === "ride" && t.plan.race === true ? bestRide(data.sessions, t.id, t.plan.segments.length) : undefined}
            onOpen={() => { setSelectedTemplate(t); }}
            onStart={() => { startFromTemplate(t.id); }}
            onToggleFavorite={() => { toggleFavorite(t.id); }}
          />
        ))}
      </div>

      {selectedTemplate && (
        <WorkoutDetails
          key={selectedTemplate.id}
          template={selectedTemplate}
          exercises={data.exercises}
          onStart={() => { startFromTemplate(selectedTemplate.id); }}
          onClose={() => { setSelectedTemplate(null); }}
          onDelete={() => {
            const id = selectedTemplate.id;
            setSelectedTemplate(null);
            update((d) => withoutProgram(d, id));
          }}
        />
      )}
      {startError && (
        <Sheet title="Can't start" onClose={() => { setStartError(null); setStartFix(null); }}>
          <p className="muted" style={{ marginTop: 0 }}>{startError}</p>
          {startFix !== null ? (
            <button className="btn" onClick={() => { setStartError(null); setStartFix(null); openSettings(startFix); }}>
              Skipan → {SECTIONS.find((x) => x.id === startFix)?.name}
            </button>
          ) : (
            <button className="btn" onClick={() => { setStartError(null); }}>
              OK
            </button>
          )}
        </Sheet>
      )}
      {runningWod && (
        <WodPlayer config={runningWod} withHr={withHr} onClose={() => { setRunningWod(null); }} />
      )}
      {runningForTime && (
        <ForTimePlayer config={runningForTime} withHr={withHr} onClose={() => { setRunningForTime(null); }} />
      )}
      {pendingHr && (
        <HrConnectSheet
          title={pendingHr.title}
          onCancel={() => { setPendingHr(null); }}
          onStart={(hr) => {
            unlockAudio(); // inside the Start tap: unlocks cues and music
            pendingHr.start(hr);
            setPendingHr(null);
          }}
        />
      )}
      {pendingRide && (
        <RideConnectSheet
          title={pendingRide.title}
          needsHr={pendingRide.segments.some((x) => x.hrZone !== undefined)}
          onCancel={() => {
            void disconnectBike().catch(() => undefined);
            setPendingRide(null);
          }}
          onStart={(withBike, withHr) => {
            unlockAudio(); // inside the Start tap: unlocks cues and music
            // Riding without it means not reading it either.
            if (!withBike) void disconnectBike().catch(() => undefined);
            setRunningRide({ ...pendingRide, withBike, withHr });
            setPendingRide(null);
          }}
        />
      )}
      {runningRide && (
        <RidePlayer
          config={runningRide}
          onClose={() => {
            // Release the bike so Body Bike or Mowl can have it back.
            void disconnectBike().catch(() => undefined);
            setRunningRide(null);
          }}
        />
      )}
    </div>
  );
}

function TemplateCard({ t, favorite, best, onOpen, onStart, onToggleFavorite }: {
  t: Template;
  favorite: boolean;
  best: number | undefined;
  onOpen: () => void;
  onStart: () => void;
  onToggleFavorite: () => void;
}) {
  const len = templateLength(t);
  const timed = t.plan.kind === "forTime" || (t.plan.kind === "ride" && t.plan.race === true);
  // The card body opens the details sheet (its music too); star and Start
  // are their own buttons beside it, never nested inside it. Slim on purpose:
  // the Hunt is for scanning, the details sheet has the rest.
  return (
    <div className="card workout-card">
      <button
        className={`workout-star ${favorite ? "on" : ""}`}
        onClick={onToggleFavorite}
        aria-pressed={favorite}
        aria-label={favorite ? `Unstar ${t.name}` : `Star ${t.name}`}
      >
        <IconStar filled={favorite} />
      </button>
      <button className="workout-card-body" onClick={onOpen} aria-label={`View ${t.name}`}>
        <strong className="workout-card-name">{t.name}</strong>
        <span className="workout-card-desc">{t.description}</span>
        <span className="workout-card-scheme">{schemeOf(t.plan)}</span>
      </button>
      <div className="workout-card-foot">
        <span className="workout-card-tags">
          <span className="chip gold">{t.branch}</span>
          <span className={`chip level-${t.level}`}>{LEVEL_LABEL[t.level]}</span>
          {len && (
            <span className="chip accent">
              <IconClock style={{ width: 12, height: 12 }} />
              {len.exact ? formatSeconds(len.seconds) : `≈ ${Math.round(len.seconds / 60)} min`}
            </span>
          )}
          {timed && (
            <span className="chip accent">
              {best != null ? `Best ${formatSeconds(best)}` : "No best"}
            </span>
          )}
        </span>
        <button className="btn primary sm workout-start-now" onClick={onStart} aria-label={`Start ${t.name} now`}>
          Start
        </button>
      </div>
    </div>
  );
}

/* ---------------------------- Active session ---------------------------- */

function ActiveSession({ session }: { session: Session }) {
  const { data, update } = useApp();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmEmptyFinish, setConfirmEmptyFinish] = useState(false);
  const exById = useMemo(
    () => new Map(data.exercises.map((e) => [e.id, e])),
    [data.exercises],
  );

  const patch = (fn: (s: Session) => Session) => {
    update((d) => upsertSession(d, fn(structuredClone(session))));
  };

  const allSets = session.entries.flatMap((e) => e.sets);
  const filledSets = allSets.filter(setHasData).length;
  const missedSets = allSets.filter(missedTarget).length;
  // A prescribed set is kept, done or not: target against actual includes
  // what was skipped. So is a set with a comment ("no cable free").
  const kept = (set: WorkoutSet) => setHasData(set) || set.note !== undefined || set.target !== undefined;

  const finish = () => {
    if (!allSets.some((set) => setHasData(set) || set.note !== undefined)) {
      setConfirmEmptyFinish(true);
      return;
    }
    doFinish();
  };

  /**
   * Close out. There is no tick: a set is done when it holds what was
   * actually lifted, a miss included (it is real work; the target shows it
   * was short). Sessions started before carry ticks of their own, so every
   * set with numbers is made done here as well.
   */
  const doFinish = () => {
    update((d) => {
      const s = structuredClone(session);
      for (const entry of s.entries) {
        for (const set of entry.sets) set.done = setHasData(set);
      }
      // Empty sets nobody prescribed are not performed work.
      s.entries = s.entries
        .map((entry) => ({ ...entry, sets: entry.sets.filter(kept) }))
        .filter((entry) => entry.sets.length > 0);
      s.finishedAt = new Date().toISOString();
      return upsertSession(d, s);
    });
  };

  return (
    <div className="screen">
      <div className="eyebrow">In progress</div>
      <div className="row">
        <input
          className="screen-title"
          style={{
            background: "transparent",
            border: "none",
            padding: 0,
            textTransform: "uppercase",
            fontSize: 24,
            fontWeight: 800,
          }}
          value={session.name}
          onChange={(e) => { patch((s) => ({ ...s, name: e.target.value })); }}
        />
      </div>
      {session.note && (
        <div className="muted" style={{ fontSize: 13, marginBottom: 10 }}>
          {session.note}
        </div>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <SessionTimer start={session.date} />
        <div className="chip accent">
          <IconCheck style={{ width: 14, height: 14 }} /> {filledSets}/{allSets.length} sets
          {missedSets > 0 ? ` · ${missedSets} missed` : ""}
        </div>
      </div>

      <BattleTrack
        cacheKey={session.templateId ?? "freestyle"}
        workoutName={session.name}
        profile={musicProfileFor(session.templateId)}
      />

      <div className="card-grid session-entries" style={{ marginTop: 14 }}>
        {session.entries.map((entry) => {
          const ex = exById.get(entry.exerciseId);
          if (!ex) return null;
          return (
            <EntryCard
              key={entry.id}
              entry={entry}
              exercise={ex}
              bestPr={bestOneRm(data, ex.id)}
              onChange={(fn) =>
                { patch((s) => {
                  s.entries = s.entries.map((e) =>
                    e.id === entry.id ? fn(structuredClone(e)) : e,
                  );
                  return s;
                }); }
              }
              onRemove={() =>
                { patch((s) => {
                  s.entries = s.entries.filter((e) => e.id !== entry.id);
                  return s;
                }); }
              }
            />
          );
        })}
      </div>

      <div className="divider" />
      <button className="btn primary" onClick={finish}>
        <IconFlag /> Finish session
      </button>
      <button
        className="btn danger ghost"
        style={{ marginTop: 10 }}
        onClick={() => { setConfirmDiscard(true); }}
      >
        <IconTrash /> Discard
      </button>

      {confirmDiscard && (
        <ConfirmSheet
          title="Discard session"
          message="Discard this session? Nothing will be saved."
          confirmLabel="Discard"
          onConfirm={() => { update((d) => deleteSession(d, session.id)); }}
          onClose={() => { setConfirmDiscard(false); }}
        />
      )}
      {confirmEmptyFinish && (
        <ConfirmSheet
          title="Finish empty session"
          message="No sets have any data. Finish anyway?"
          confirmLabel="Finish"
          danger={false}
          onConfirm={() => { doFinish(); }}
          onClose={() => { setConfirmEmptyFinish(false); }}
        />
      )}
    </div>
  );
}

function SessionTimer({ start }: { start: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => { setNow(Date.now()); }, 1000);
    return () => { clearInterval(id); };
  }, []);
  const elapsed = (now - new Date(start).getTime()) / 1000;
  return (
    <div className="chip">
      <IconClock style={{ width: 14, height: 14 }} /> {formatSeconds(elapsed)}
    </div>
  );
}

function bestOneRm(
  data: ReturnType<typeof useApp>["data"],
  exerciseId: string,
): number {
  // The standing record, not the first match: manual PRs used to be stored
  // ahead of the computed ones, so .find() let a single low manual entry
  // shadow the real best and flag every working set as "on pace".
  return bestPRFor(data.prs, exerciseId, "1rm")?.value ?? 0;
}

function EntryCard({
  entry,
  exercise,
  bestPr,
  onChange,
  onRemove,
}: {
  entry: SessionEntry;
  exercise: Exercise;
  bestPr: number;
  onChange: (fn: (e: SessionEntry) => SessionEntry) => void;
  onRemove: () => void;
}) {
  const cols = columnsFor(exercise.metric);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmRemoveSet, setConfirmRemoveSet] = useState<string | null>(null);
  // How to do it, mid-session: the same sheet as the Lore's exercise library.
  const [guide, setGuide] = useState(false);
  const logged = entry.sets.filter((s) => setHasData(s) || s.note !== undefined).length;
  // Sets whose comment field is open; one with a comment always shows it.
  const [noting, setNoting] = useState<ReadonlySet<string>>(() => new Set());

  // No tick: a set is done exactly when it holds what was done.
  const setField = (setId: string, field: Partial<WorkoutSet>) =>
    { onChange((e) => {
      e.sets = e.sets.map((s) => {
        if (s.id !== setId) return s;
        const next = { ...s, ...field };
        return { ...next, done: setHasData(next) };
      });
      return e;
    }); };

  // Shape only. The previous set's numbers show up as placeholders instead,
  // so a failed attempt can't inherit the last good lift and be logged.
  const addSet = () =>
    { onChange((e) => {
      e.sets = [...e.sets, emptySet()];
      return e;
    }); };

  const removeSet = (setId: string) =>
    { onChange((e) => {
      e.sets = e.sets.filter((s) => s.id !== setId);
      return e;
    }); };

  const askRemoveSet = (s: WorkoutSet) => {
    if (setHasData(s) || s.note !== undefined) setConfirmRemoveSet(s.id);
    else removeSet(s.id);
  };

  return (
    <div className="card session-entry">
      <div className="row">
        <button className="entry-title" onClick={() => { setGuide(true); }} aria-label={`How to: ${exercise.name}`}>
          <h3 style={{ fontSize: 17 }}>{exercise.name}</h3>
          <div className="faint" style={{ fontSize: 12 }}>
            {exercise.category}
          </div>
        </button>
        <div className="row" style={{ gap: 8, flexShrink: 0 }}>
          <button className="check" onClick={() => { setGuide(true); }} aria-label="How to">
            <IconBook />
          </button>
          {/* One tap to prune a station you're skipping; confirm once it
              holds logged work — deleting an entry drops its sets for good. */}
          <button
            className="check"
            onClick={() => {
              if (logged > 0) setConfirmRemove(true);
              else onRemove();
            }}
            aria-label="Remove"
          >
            <IconTrash />
          </button>
        </div>
      </div>
      {guide && <ExerciseSheet exercise={exercise} onClose={() => { setGuide(false); }} />}

      <div className="sets">
        <div
          className="set-head"
          style={{ gridTemplateColumns: gridTemplate(cols.length) }}
        >
          <span>Set</span>
          {cols.map((c) => (
            <span key={c.key}>{c.label}</span>
          ))}
          <span></span>
        </div>
        {entry.sets.map((s, i) => {
          const prev = entry.sets[i - 1];
          const isPr =
            exercise.metric === "weight_reps" &&
            s.weight != null &&
            s.reps != null &&
            s.reps > 0 &&
            bestPr > 0 &&
            estimate1RM(s.weight, s.reps) > bestPr;
          const target = s.target;
          const missed = missedTarget(s);
          const noteOpen = noting.has(s.id) || s.note !== undefined;
          return (
            <div
              key={s.id}
              className="set-row"
              style={{ gridTemplateColumns: gridTemplate(cols.length) }}
            >
              {target && (
                <div className={`set-target${missed ? " missed" : ""}`} style={{ gridColumn: "1 / -1" }}>
                  Target {targetText(exercise.metric, target)}{missed ? " · missed" : ""}
                </div>
              )}
              <div className="set-idx">{i + 1}</div>
              {cols.map((c) => {
                // The target, else the set above: a hint, not a value. It
                // greys out and is never logged unless the athlete types it.
                const fromTarget = target ? c.get({ id: s.id, done: false, ...target }) : "";
                const hint = fromTarget !== "" ? fromTarget : prev ? c.get(prev) : "";
                return (
                  <NumInput
                    key={c.key}
                    initial={c.get(s)}
                    placeholder={hint === "" ? c.placeholder : hint}
                    isTime={c.isTime ?? false}
                    whole={c.whole ?? false}
                    onChange={(v) => { setField(s.id, c.set(v)); }}
                  />
                );
              })}
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <button
                  className={`check ${noteOpen ? "on" : ""}`}
                  onClick={() => {
                    setNoting((open) => {
                      const next = new Set(open);
                      if (next.has(s.id)) next.delete(s.id);
                      else next.add(s.id);
                      return next;
                    });
                  }}
                  aria-label="Comment"
                >
                  <IconChats />
                </button>
              </div>
              {noteOpen && (
                <SetNote
                  initial={s.note ?? ""}
                  onChange={(text) => { setField(s.id, { note: text.trim() === "" ? undefined : text }); }}
                />
              )}
              {isPr && (
                <div className="pr-badge" style={{ gridColumn: "1 / -1", marginTop: 2 }}>
                  ★ On pace for a new 1RM
                </div>
              )}
              <div style={{ gridColumn: "1 / -1", textAlign: "right" }}>
                {entry.sets.length > 1 && (
                  <button
                    className="link faint"
                    style={{ fontSize: 12 }}
                    onClick={() => { askRemoveSet(s); }}
                  >
                    remove set
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <button className="btn sm ghost" style={{ marginTop: 8 }} onClick={addSet}>
        <IconPlus /> Add set
      </button>

      {confirmRemove && (
        <ConfirmSheet
          title="Remove exercise"
          message={
            `Remove ${exercise.name}? Its ${logged} logged ` +
            `${logged === 1 ? "set" : "sets"} will be deleted.`
          }
          confirmLabel="Remove"
          onConfirm={onRemove}
          onClose={() => { setConfirmRemove(false); }}
        />
      )}
      {confirmRemoveSet != null && (
        <ConfirmSheet
          title="Remove set"
          message="This set has data. Delete it?"
          confirmLabel="Remove"
          onConfirm={() => { removeSet(confirmRemoveSet); }}
          onClose={() => { setConfirmRemoveSet(null); }}
        />
      )}
    </div>
  );
}

/* ------------------------------- Set inputs ------------------------------ */

/** A set's comment ("stalled at 9, left shoulder"), saved as it is typed. */
function SetNote({ initial, onChange }: { initial: string; onChange: (text: string) => void }) {
  const [text, setText] = useState(initial);
  return (
    <input
      className="set-note"
      style={{ gridColumn: "1 / -1" }}
      type="text"
      placeholder="Comment"
      aria-label="Comment"
      maxLength={200}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value);
      }}
    />
  );
}

interface Col {
  key: string;
  label: string;
  placeholder: string;
  /** Takes mm:ss rather than a decimal. */
  isTime?: boolean;
  /** Whole numbers only: "5.5" reps is shown red and never logged. */
  whole?: boolean;
  get: (s: WorkoutSet) => string;
  set: (v: number | undefined) => Partial<WorkoutSet>;
}

const weightCol: Col = {
  key: "w",
  label: "kg",
  placeholder: "0",
  get: (s) => (s.weight == null ? "" : roundW(s.weight).toString()),
  set: (v) => ({ weight: v }),
};

const repsCol: Col = {
  key: "r",
  label: "reps",
  placeholder: "0",
  whole: true,
  get: (s) => (s.reps == null ? "" : s.reps.toString()),
  set: (v) => ({ reps: v }),
};

const distCol: Col = {
  key: "d",
  label: "km",
  placeholder: "0",
  get: (s) => (s.meters == null ? "" : kmFromMeters(s.meters).toString()),
  set: (v) => ({ meters: v == null ? undefined : metersFromKm(v) }),
};

const timeCol: Col = {
  key: "t",
  label: "time",
  placeholder: "mm:ss",
  isTime: true,
  get: (s) => {
    if (s.seconds == null) return "";
    return formatSeconds(s.seconds);
  },
  set: (v) => ({ seconds: v }), // NumInput parses mm:ss into seconds
};

function columnsFor(metric: Exercise["metric"]): Col[] {
  switch (metric) {
    case "weight_reps":
      return [weightCol, repsCol];
    case "reps":
      return [repsCol];
    case "time":
      return [timeCol];
    case "distance_time":
      return [distCol, timeCol];
  }
}

function gridTemplate(numCols: number): string {
  // set index + N inputs + check
  return `28px ${"1fr ".repeat(numCols)}44px`;
}

/**
 * Numeric/text input with its own string buffer so partial entries
 * (e.g. "2." or "1:0") don't fight React's controlled value.
 *
 * Text that doesn't parse leaves the stored value alone and turns the
 * field red. Writing undefined instead erased the number the athlete was
 * looking at — the buffer keeps rendering, so nothing said it was gone.
 */
function NumInput({
  initial,
  placeholder,
  isTime,
  whole,
  onChange,
}: {
  initial: string;
  placeholder: string;
  isTime: boolean;
  whole: boolean;
  onChange: (v: number | undefined) => void;
}) {
  const [text, setText] = useState(initial);
  const parse = isTime ? parseTime : whole ? parseWhole : parseDecimal;
  // "1:" is halfway to "1:30", not a mistake — judge a settled buffer only.
  const invalid =
    text.trim() !== "" && !/[.,:]$/.test(text) && parse(text) === undefined;

  return (
    <input
      className={invalid ? "invalid" : undefined}
      inputMode={isTime ? "text" : whole ? "numeric" : "decimal"}
      placeholder={placeholder}
      value={text}
      onChange={(e) => {
        const t = e.target.value;
        setText(t);
        const v = parse(t);
        if (v !== undefined || t.trim() === "") onChange(v);
      }}
    />
  );
}
