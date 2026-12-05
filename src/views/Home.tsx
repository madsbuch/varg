import { useMemo, useState } from "react";
import type { Tab } from "../App";
import type { SagaView } from "./History";
import type { CalendarEntry, Template } from "../types";
import { useApp } from "../lib/app-context";
import { IconCheck, IconFlame, IconPlus } from "../components/icons";
import { ConfirmSheet, Sheet } from "../components/ui";
import { ScreenHeader } from "../components/ScreenHeader";
import { ReadinessCard } from "../components/Watch";
import { loadGarminKey, useGarmin } from "../lib/garmin";
import {
  addDays,
  DAYS_AHEAD,
  dayLabel,
  dayOf,
  entriesOn,
  entryTemplate,
  isDone,
  libraryPrograms,
  movedEntry,
  withEntry,
  withoutEntry,
} from "../lib/calendar";
import { templatesWith } from "../lib/programs";
import { templateLength } from "../lib/catalog";
import { formatSeconds } from "../lib/units";
import { schemeOf } from "../lib/plan";
import { uid } from "../lib/store";
import { measureLabel, progressLabel, weekEnd, weekOf, weekProgress, workoutsNow, type TargetProgress, type WeekProgress } from "../lib/goals";
import { openSettings } from "../lib/nav";

/** How far ahead an entry can be moved from the Den. */
const MOVE_DAYS = 14;

function startOfWeek(): number {
  const d = new Date();
  const day = (d.getDay() + 6) % 7; // Monday = 0
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - day);
  return d.getTime();
}

const lengthOf = (t: Template) => {
  const len = templateLength(t);
  return len ? (len.exact ? formatSeconds(len.seconds) : `≈ ${Math.round(len.seconds / 60)} min`) : "";
};

/**
 * The Den: the workout calendar (.spec/calendar.json). Today first, with its
 * planned workouts to start, then the days ahead. Mímir plans; here the
 * owner moves a workout, takes it off, or puts one from the Hunt on a day.
 */
// Spec: CAL-3, CAL-5
export default function Home({ goto, openWorkout }: { goto: (t: Tab, view?: SagaView) => void; openWorkout: (id: string) => void }) {
  const { data, update } = useApp();
  const garmin = useGarmin();
  // Read once per mount: the Den remounts on every visit.
  const [today] = useState(() => dayOf(Date.now()));
  const [acting, setActing] = useState<CalendarEntry | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const hasGarmin = loadGarminKey() !== "";

  const days = useMemo(() => Array.from({ length: DAYS_AHEAD + 1 }, (_, i) => addDays(today, i)), [today]);

  const finished = useMemo(() => data.sessions.filter((s) => s.finishedAt), [data.sessions]);
  const thisWeek = useMemo(() => {
    const wk = startOfWeek();
    return finished.filter((s) => new Date(s.date).getTime() >= wk).length;
  }, [finished]);
  const streak = useMemo(() => {
    // consecutive days (back from today) with at least one finished session
    const done = new Set(finished.map((s) => new Date(s.date).toDateString()));
    let n = 0;
    const d = new Date();
    if (!done.has(d.toDateString())) d.setDate(d.getDate() - 1);
    while (done.has(d.toDateString())) {
      n++;
      d.setDate(d.getDate() - 1);
    }
    return n;
  }, [finished]);

  const todays = entriesOn(data, today);
  const week = useMemo(() => weekProgress(data, weekOf(today), workoutsNow(data, garmin.activities)), [data, today, garmin.activities]);

  return (
    <div className="screen den">
      <ScreenHeader eyebrow={`Den · ${dayLabel(today)}`} title="Today" />

      <div className="den-stats">
        <span><strong>{thisWeek}</strong> this week</span>
        <span className="den-dot" aria-hidden>·</span>
        <span><strong>{streak}</strong> day streak <IconFlame className="den-flame" /></span>
        <span className="den-dot" aria-hidden>·</span>
        <button className="link" onClick={() => { goto("history", "sessions"); }}>{finished.length} in the Saga</button>
      </div>

      <section className="den-today">
        {todays.length === 0 ? (
          <div className="den-today-empty">
            <div className="den-today-empty-title">Nothing planned</div>
            <div className="den-today-actions">
              <button className="btn primary sm" onClick={() => { goto("mimir"); }}>Plan with Mímir</button>
              <button className="btn sm" onClick={() => { setAdding(today); }}>Add a workout</button>
            </div>
          </div>
        ) : (
          <>
            {todays.map((e) => (
              <TodayRow key={e.id} entry={e} onStart={() => { openWorkout(e.templateId); }} onMore={() => { setActing(e); }} />
            ))}
            <button className="den-add-today" onClick={() => { setAdding(today); }}>
              <IconPlus /> Add a workout
            </button>
          </>
        )}
      </section>

      {week.goal && <WeekCard week={week} today={today} hasGarmin={hasGarmin} />}

      {hasGarmin && (garmin.readiness ?? garmin.error) && (
        <ReadinessCard
          readiness={garmin.readiness}
          stale={garmin.readiness !== undefined && garmin.readiness.date !== today}
          error={garmin.error}
        />
      )}

      <div className="section-label">Coming days</div>
      <div className="den-days">
        {days.slice(1).map((day) => {
          const entries = entriesOn(data, day);
          return (
            <div key={day} className="den-day">
              <div className="den-day-label">
                <span className="den-day-name">{dayLabel(day, today).split(" ")[0]}</span>
                <span className="den-day-date">{day === addDays(today, 1) ? dayLabel(day) : dayLabel(day).split(" ").slice(1).join(" ")}</span>
              </div>
              <div className="den-day-entries">
                {entries.length === 0 && <span className="den-rest">Rest</span>}
                {entries.map((e) => {
                  const t = entryTemplate(data.programs, e);
                  return (
                    <button key={e.id} className="den-entry" onClick={() => { setActing(e); }}>
                      <span className="den-entry-name">{t?.name ?? "Program gone"}</span>
                      <span className="den-entry-sub">{e.note ?? (t ? lengthOf(t) : "")}</span>
                    </button>
                  );
                })}
              </div>
              <button className="den-day-add" aria-label={`Add a workout on ${dayLabel(day)}`} onClick={() => { setAdding(day); }}>
                <IconPlus />
              </button>
            </div>
          );
        })}
      </div>

      {acting && (
        <EntrySheet
          entry={acting}
          today={today}
          onOpen={() => { setActing(null); openWorkout(acting.templateId); }}
          onMove={(date) => { update((d) => movedEntry(d, acting.id, date)); setActing(null); }}
          onRemove={() => { update((d) => withoutEntry(d, acting.id)); setActing(null); }}
          onClose={() => { setActing(null); }}
        />
      )}
      {adding !== null && (
        <AddSheet
          day={adding}
          today={today}
          onPick={(templateId) => {
            const entry: CalendarEntry = { id: uid("cal"), date: adding, templateId, createdAt: new Date().toISOString() };
            update((d) => withEntry(d, entry));
            setAdding(null);
          }}
          onClose={() => { setAdding(null); }}
        />
      )}
    </div>
  );
}

/** Days left in the week, today included. */
function daysLeft(week: string, today: string): number {
  let n = 0;
  for (let d = today; d <= weekEnd(week); d = addDays(d, 1)) n++;
  return n;
}

/**
 * This week against the weekly goal (.spec/goals.json): each counter as
 * done against its goal, met or over its cap. The app's count from what
 * was done; a counter opens what it counted.
 */
// Spec: GOL-5
function WeekCard({ week, today, hasGarmin }: { week: WeekProgress; today: string; hasGarmin: boolean }) {
  const [open, setOpen] = useState<TargetProgress | null>(null);
  const left = daysLeft(week.week, today);
  const hr = week.targets.some((t) => t.target.measure.kind === "hard" || t.target.measure.kind === "zoneMinutes");
  return (
    <section className="den-week">
      <div className="den-week-head">
        <span className="den-week-title">This week</span>
        <span className="den-week-left">{left === 1 ? "Last day" : `${left} days left`}</span>
      </div>
      {week.targets.map((t) => {
        const pct = Math.min(100, Math.round((t.value / t.target.goal) * 100));
        return (
          <button key={t.target.label} className={`den-week-row ${t.met ? "met" : ""} ${t.over ? "over" : ""}`} onClick={() => { setOpen(t); }}>
            <span className="den-week-label">{t.target.label}</span>
            <span className="den-week-bar" aria-hidden><i style={{ width: `${pct}%` }} /></span>
            <span className="den-week-count">{t.met && !t.over ? <IconCheck /> : null}{progressLabel(t)}</span>
          </button>
        );
      })}
      {week.noHeartRate.length > 0 && (
        <div className="den-week-warn">No HR · {week.noHeartRate.map((w) => w.name).join(", ")}</div>
      )}
      {hr && !hasGarmin && (
        <button className="den-week-warn link" onClick={() => { openSettings("garmin"); }}>No watch · strap only</button>
      )}
      {open && (
        <Sheet title={open.target.label} onClose={() => { setOpen(null); }}>
          <div className="muted" style={{ marginTop: -4, marginBottom: 12 }}>
            {progressLabel(open)}{open.target.cap !== undefined ? ` · max ${open.target.cap}` : ""} · {measureLabel(open.target.measure)}
          </div>
          {open.counted.length === 0 && <div className="muted">Nothing yet</div>}
          {open.counted.map((w) => (
            <div key={w.key} className="den-week-counted">
              <span className="den-entry-name">{w.name}</span>
              <span className="den-entry-sub">{dayLabel(w.day, today)}</span>
            </div>
          ))}
          {week.goal && <div className="den-week-why">{week.goal.text}</div>}
        </Sheet>
      )}
    </section>
  );
}

/** Today's planned workout: what it is, and Start; done once its session is logged. */
function TodayRow({ entry, onStart, onMore }: { entry: CalendarEntry; onStart: () => void; onMore: () => void }) {
  const { data } = useApp();
  const t = entryTemplate(data.programs, entry);
  const done = isDone(data, entry);
  return (
    <div className={`den-today-row ${done ? "done" : ""}`}>
      <button className="den-today-text" onClick={onMore}>
        <span className="den-today-name">{t?.name ?? "Program gone"}</span>
        {entry.note !== undefined && <span className="den-today-note">{entry.note}</span>}
        {t && <span className="den-today-scheme">{schemeOf(t.plan)}{lengthOf(t) ? ` · ${lengthOf(t)}` : ""}</span>}
      </button>
      {done ? (
        <span className="den-done"><IconCheck /> Done</span>
      ) : (
        <button className="btn primary sm den-start" disabled={!t} onClick={onStart}>Start</button>
      )}
    </div>
  );
}

/** A planned workout's actions: open it, move it to another day, take it off. */
function EntrySheet({ entry, today, onOpen, onMove, onRemove, onClose }: {
  entry: CalendarEntry;
  today: string;
  onOpen: () => void;
  onMove: (date: string) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const { data } = useApp();
  const [removing, setRemoving] = useState(false);
  const t = entryTemplate(data.programs, entry);
  const oneOff = data.programs.some((p) => p.id === entry.templateId && p.oneOff === true);
  const days = Array.from({ length: MOVE_DAYS }, (_, i) => addDays(today, i)).filter((d) => d !== entry.date);
  return (
    <Sheet title={t?.name ?? "Program gone"} onClose={onClose}>
      <div className="muted" style={{ marginTop: -4, marginBottom: 12 }}>
        {dayLabel(entry.date, today)}{entry.note !== undefined ? ` · ${entry.note}` : ""}{oneOff ? " · made for this day" : ""}
      </div>
      {t && <button className="btn primary" onClick={onOpen}>Open workout</button>}
      <div className="section-label">Move to</div>
      <div className="den-move">
        {days.map((d) => (
          <button key={d} className="filter-chip" onClick={() => { onMove(d); }}>{dayLabel(d, today)}</button>
        ))}
      </div>
      <button className="link danger-link den-remove" onClick={() => { setRemoving(true); }}>
        Take off {dayLabel(entry.date, today)}
      </button>
      {removing && (
        <ConfirmSheet
          title={`Take ${t?.name ?? "it"} off ${dayLabel(entry.date, today)}?`}
          message={oneOff ? "It was made for this day, so it goes too." : "It stays in the Hunt."}
          confirmLabel="Take off"
          onConfirm={onRemove}
          onClose={() => { setRemoving(false); }}
        />
      )}
    </Sheet>
  );
}

/** Put a workout from the Hunt on a day. */
function AddSheet({ day, today, onPick, onClose }: { day: string; today: string; onPick: (templateId: string) => void; onClose: () => void }) {
  const { data } = useApp();
  const [q, setQ] = useState("");
  const all = useMemo(
    () => templatesWith(libraryPrograms(data.programs)).sort((a, b) => a.name.localeCompare(b.name, "da", { numeric: true })),
    [data.programs],
  );
  const term = q.trim().toLowerCase();
  const shown = term === "" ? all : all.filter((t) => t.name.toLowerCase().includes(term) || t.branch.toLowerCase().includes(term));
  return (
    <Sheet title={`Add to ${dayLabel(day, today)}`} onClose={onClose}>
      <input placeholder="Search workouts…" value={q} onChange={(e) => { setQ(e.target.value); }} />
      <div className="den-pick">
        {shown.map((t) => (
          <button key={t.id} className="den-pick-row" onClick={() => { onPick(t.id); }}>
            <span className="den-entry-name">{t.name}</span>
            <span className="den-entry-sub">{schemeOf(t.plan)}{lengthOf(t) ? ` · ${lengthOf(t)}` : ""}</span>
          </button>
        ))}
        {shown.length === 0 && <div className="muted" style={{ padding: "12px 0" }}>No workout matches</div>}
      </div>
    </Sheet>
  );
}
