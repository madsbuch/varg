import { formatDateWith } from "../lib/dates";
import { useMemo, useState } from "react";
import type { Session } from "../types";
import { useApp } from "../lib/app-context";
import { formatSeconds } from "../lib/units";
import { SessionDetails, sessionSeconds } from "../components/SessionDetails";
import { Segmented, Stat } from "../components/ui";
import { ScreenHeader } from "../components/ScreenHeader";
import Library from "./Library";
import Records from "./Records";
import Form from "./Form";
import { IconScroll } from "../components/icons";
import { useIncremental } from "../components/Incremental";
import { WatchDetails, WatchRow } from "../components/Watch";
import { matchSessions, useGarmin, type GarminActivity } from "../lib/garmin";

/** A list row for one finished session; tapping it opens the details. */
export function SessionRow({ session, watch, onOpen }: {
  session: Session;
  /** The watch activity it overlaps, if any. */
  watch?: GarminActivity | undefined;
  onOpen: () => void;
}) {
  const seconds = sessionSeconds(session);
  const n = session.entries.length;
  const d = new Date(session.date);
  const when = `${formatDateWith(d, undefined, { weekday: "short", day: "numeric", month: "short" })}, ${formatDateWith(d, undefined, { hour: "2-digit", minute: "2-digit" })}`;
  return (
    <button className="list-item" onClick={onOpen}>
      <div style={{ minWidth: 0 }}>
        <div className="title">{session.name}</div>
        <div className="sub">
          {when} · {n} exercise{n === 1 ? "" : "s"}
          {/* Garmin is the record; the strap's own reading only fills in without it. */}
          {watch?.avgHr != null
            ? ` · ♥ ${Math.round(watch.avgHr)}`
            : session.heartRate && ` · ♥ ${session.heartRate.avg}`}
        </div>
      </div>
      {seconds != null && (
        <span className="chip" style={{ flexShrink: 0 }}>{formatSeconds(seconds)}</span>
      )}
    </button>
  );
}

export type SagaView = "sessions" | "form" | "records" | "lore";

type Entry =
  | { kind: "session"; at: number; session: Session }
  | { kind: "watch"; at: number; activity: GarminActivity };

/**
 * Saga: the athlete's story. Every finished session, newest first and
 * grouped by month (Log), the measured form (Form), the personal records they set (Records), and
 * the lore: the exercise library with the music library inside it.
 */
export default function History({ view, setView }: {
  view: SagaView;
  setView: (v: SagaView) => void;
}) {
  const { data } = useApp();
  const garmin = useGarmin();
  const [openId, setOpenId] = useState<string | null>(null);
  const [openWatch, setOpenWatch] = useState<GarminActivity | null>(null);

  const finished = useMemo(
    () =>
      data.sessions
        .filter((s) => s.finishedAt)
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()),
    [data.sessions],
  );

  // A watch activity that overlaps a Varg session belongs to it; the rest
  // were recorded on the watch alone and get their own rows.
  const matches = useMemo(() => matchSessions(finished, garmin.activities), [finished, garmin.activities]);
  const watchOnly = useMemo(() => {
    const used = new Set([...matches.values()].map((a) => a.id));
    return garmin.activities.filter((a) => !used.has(a.id));
  }, [matches, garmin.activities]);

  const months = useMemo(() => {
    const entries: Entry[] = [
      ...finished.map((s): Entry => ({ kind: "session", at: new Date(s.date).getTime(), session: s })),
      ...watchOnly.map((a): Entry => ({ kind: "watch", at: a.start, activity: a })),
    ].sort((a, b) => b.at - a.at);
    const groups: { label: string; entries: Entry[] }[] = [];
    for (const e of entries) {
      const label = formatDateWith(e.at, undefined, { month: "long", year: "numeric" });
      const last = groups[groups.length - 1];
      if (last?.label === label) last.entries.push(e);
      else groups.push({ label, entries: [e] });
    }
    return groups;
  }, [finished, watchOnly]);

  const totalSeconds = useMemo(
    () =>
      finished.reduce((a, s) => a + (sessionSeconds(s) ?? 0), 0) +
      watchOnly.reduce((a, w) => a + w.seconds, 0),
    [finished, watchOnly],
  );

  // Infinite scroll (the Log can hold years of watch activities): the first
  // rows, then more as the end comes near, the months cut where the rows end.
  const totalRows = useMemo(() => months.reduce((a, m) => a + m.entries.length, 0), [months]);
  const { shown, sentinel } = useIncremental(totalRows, view);
  const shownMonths = useMemo(() => {
    const out: { label: string; total: number; entries: Entry[] }[] = [];
    let left = shown;
    for (const m of months) {
      if (left <= 0) break;
      out.push({ label: m.label, total: m.entries.length, entries: m.entries.slice(0, left) });
      left -= m.entries.length;
    }
    return out;
  }, [months, shown]);

  // Looked up by id so a delete from the sheet closes it cleanly.
  const open = openId ? data.sessions.find((s) => s.id === openId) : undefined;

  const header = (
    <>
      <ScreenHeader eyebrow="Saga · Old Norse for story" title={view === "records" ? "Great deeds" : view === "lore" ? "Lore" : view === "form" ? "Form" : "Every hunt"} />
      <div style={{ marginBottom: 16 }}>
        <Segmented
          value={view}
          options={[
            { value: "sessions", label: "Log" },
            { value: "form", label: "Form" },
            { value: "records", label: "Records" },
            { value: "lore", label: "Lore" },
          ]}
          onChange={setView}
        />
      </div>
    </>
  );
  if (view === "lore") return <Library header={header} />;

  return (
    <div className="screen">
      {header}

      {view === "records" ? <Records /> : view === "form" ? <Form /> : <>

      <div className="stat-grid">
        <Stat n={finished.length + watchOnly.length} l="Sessions" />
        <Stat n={Math.round(totalSeconds / 3600)} l="Hours" />
        <Stat n={months.length} l="Months" />
      </div>

      {months.length === 0 ? (
        <div className="empty">
          <IconScroll />
          <div style={{ fontWeight: 700, color: "var(--text)" }}>No sessions yet</div>
          <div style={{ marginTop: 4 }}>Finish a hunt and it is written here.</div>
        </div>
      ) : (
        shownMonths.map((m) => (
          <div key={m.label}>
            <div className="section-label">
              {m.label} · {m.total}
            </div>
            <div className="card-grid">
              {m.entries.map((e) =>
                e.kind === "session" ? (
                  <SessionRow
                    key={e.session.id}
                    session={e.session}
                    watch={matches.get(e.session.id)}
                    onOpen={() => { setOpenId(e.session.id); }}
                  />
                ) : (
                  <WatchRow key={`w${e.activity.id}`} activity={e.activity} onOpen={() => { setOpenWatch(e.activity); }} />
                ),
              )}
            </div>
          </div>
        ))
      )}
      {sentinel}
      </>}

      {open && <SessionDetails session={open} onClose={() => { setOpenId(null); }} />}
      {openWatch && <WatchDetails activity={openWatch} onClose={() => { setOpenWatch(null); }} />}
    </div>
  );
}
