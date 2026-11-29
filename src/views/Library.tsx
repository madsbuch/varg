import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Category, Exercise } from "../types";
import { useApp } from "../lib/app-context";
import { libraryFor } from "../lib/library";
import { collapsePRs, prKindLabel } from "../lib/prs";
import ExerciseAnim from "../components/ExerciseAnim";
import { Sheet } from "../components/ui";
import { formatSeconds, kmFromMeters, roundW } from "../lib/units";
import { MusicScreen, type MusicRoute } from "./Music";
import { useBackHandler } from "../lib/back";
import { scrollContentTop } from "../lib/scroll";
import { IconDocument, IconMusic, IconTarget } from "../components/icons";
import { LazyThumb, useIncremental } from "../components/Incremental";
import { takeLoreRequest, type LoreRoute } from "../lib/nav";
import { DocumentScreen, DocumentsScreen, ThesisScreen, ThesisVersionScreen } from "./Lore";
import { currentThesis, thesisVersions } from "../lib/thesis";

type Route = MusicRoute | LoreRoute;
const isLore = (r: Route): r is LoreRoute => r.page === "thesis" || r.page === "thesis-version" || r.page === "documents" || r.page === "document";

/** The stack a request from Mímir opens: a version or a document over its list, so Back lands there. */
function initialStack(): Route[] {
  const r = takeLoreRequest();
  if (!r) return [];
  if (r.page === "thesis-version") return [{ page: "thesis" }, r];
  if (r.page === "document") return [{ page: "documents" }, r];
  return [r];
}

const CATEGORIES: (Category | "all")[] = [
  "all",
  "strength",
  "bodyweight",
  "core",
  "conditioning",
  "cardio",
  "ruck",
];

const METRIC_LABEL: Record<Exercise["metric"], string> = {
  weight_reps: "kg × reps",
  reps: "reps",
  time: "time",
  distance_time: "km + time",
};

/**
 * Lore: the training thesis, the document library, the music library and
 * the exercise library. A part of the Saga (its header comes from there),
 * not a tab of its own.
 */
export default function Library({ header }: { header: ReactNode }) {
  const { data } = useApp();
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<Category | "all">("all");
  const [open, setOpen] = useState<Exercise | null>(null);
  // The music library's screens, as a stack on top of this page: Back pops one (Spec: SKP-2).
  const [stack, setStack] = useState<Route[]>(initialStack);
  const push = useCallback((r: Route) => { setStack((st) => [...st, r]); }, []);
  const pop = useCallback(() => { setStack((st) => st.slice(0, -1)); }, []);
  useBackHandler(stack.length > 0, useCallback(() => { pop(); return true; }, [pop]));
  const route = stack[stack.length - 1];
  useEffect(() => { scrollContentTop(); }, [route]);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return data.exercises
      // See ExercisePicker: superseded built-ins are data, not choices.
      .filter((e) => !e.deprecated)
      .filter((e) => cat === "all" || e.category === cat)
      .filter(
        (e) =>
          !term ||
          e.name.toLowerCase().includes(term) ||
          e.muscles.some((m) => m.toLowerCase().includes(term)),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [data.exercises, q, cat]);
  // Infinite scroll: every row animates, and solving a hundred animations at
  // once is what made the Lore slow to open. A search or category starts over.
  const { shown, sentinel } = useIncremental(filtered.length, `${q}|${cat}`, 20);

  const thesis = currentThesis(data);
  const docs = data.documents;
  const reading = docs.filter((d) => d.status === "pending").length;
  const failed = docs.filter((d) => d.status === "error").length;

  if (route && isLore(route)) {
    if (route.page === "thesis") return <ThesisScreen push={push} pop={pop} />;
    if (route.page === "thesis-version") return <ThesisVersionScreen id={route.id} pop={pop} />;
    if (route.page === "documents") return <DocumentsScreen push={push} pop={pop} />;
    return <DocumentScreen id={route.id} pop={pop} />;
  }
  if (route) return <MusicScreen route={route} push={push} pop={pop} />;

  return (
    <div className="screen">
      {header}

      {/* Spec: THS-4, DOC-7 */}
      <button className="list-item" style={{ marginBottom: 8 }} onClick={() => { push({ page: "thesis" }); }}>
        <IconTarget width={24} height={24} style={{ flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="title">Training thesis</div>
          <div className="sub">{thesis ? `${thesis.title} · v${thesisVersions(data).length}` : "None yet · Mímir writes it with you"}</div>
        </div>
        <span className="chip">›</span>
      </button>
      <button className="list-item" style={{ marginBottom: 8 }} onClick={() => { push({ page: "documents" }); }}>
        <IconDocument width={24} height={24} style={{ flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="title">Documents</div>
          <div className="sub">
            {docs.length === 0 ? "Blood tests · scans · letters" : `${docs.length} document${docs.length === 1 ? "" : "s"}`}
            {reading > 0 && ` · ${reading} reading`}
            {failed > 0 && <span style={{ color: "var(--danger)" }}> · {failed} not read</span>}
          </div>
        </div>
        <span className="chip">›</span>
      </button>
      <button className="list-item" style={{ marginBottom: 12 }} onClick={() => { push({ page: "music" }); }}>
        <IconMusic width={24} height={24} style={{ flexShrink: 0 }} />
        <div style={{ flex: 1 }}>
          <div className="title">Music library</div>
          <div className="sub">Song sets · own tracks · composer</div>
        </div>
        <span className="chip">›</span>
      </button>

      <input
        placeholder="Search exercises or muscles…"
        value={q}
        onChange={(e) => { setQ(e.target.value); }}
      />

      <div className="scroll-x" style={{ marginTop: 10 }}>
        {CATEGORIES.map((c) => (
          <button
            key={c}
            className={`chip ${cat === c ? "accent" : ""}`}
            onClick={() => { setCat(c); }}
          >
            {c}
          </button>
        ))}
      </div>

      <div className="card-grid" style={{ marginTop: 12 }}>
        {filtered.slice(0, shown).map((ex) => (
          <button key={ex.id} className="list-item" onClick={() => { setOpen(ex); }}>
            <div className="row" style={{ justifyContent: "flex-start", gap: 14 }}>
              <LazyThumb>
                <ExerciseAnim anim={libraryFor(ex).anim} size={62} />
              </LazyThumb>
              <div>
                <div className="title">{ex.name}</div>
                <div className="sub">
                  {ex.category}
                  {ex.muscles.length > 0 && ` · ${ex.muscles.join(", ")}`}
                </div>
              </div>
            </div>
          </button>
        ))}
        {filtered.length === 0 && <div className="empty">No matches.</div>}
      </div>
      {sentinel}

      {open && <ExerciseSheet exercise={open} onClose={() => { setOpen(null); }} />}
    </div>
  );
}

function ExerciseSheet({
  exercise,
  onClose,
}: {
  exercise: Exercise;
  onClose: () => void;
}) {
  const { data } = useApp();
  const lib = libraryFor(exercise);
  // Collapsed to the record that stands per kind — one row per stored PR
  // showed a superseded manual entry as a second, contradictory number.
  const rows = collapsePRs(data.prs).filter((r) => r.exerciseId === exercise.id);

  const prText = (kind: string, value: number, reps?: number): string => {
    switch (kind) {
      case "1rm":
      case "weight":
        return `${roundW(value)} kg${reps ? ` × ${reps}` : ""}`;
      case "reps":
        return `${value} reps`;
      case "time":
        return formatSeconds(value);
      case "distance":
        return `${kmFromMeters(value)} km`;
      default:
        return `${value}`;
    }
  };

  return (
    <Sheet title={exercise.name} onClose={onClose}>
      <div className="anim-stage">
        <ExerciseAnim anim={lib.anim} size={170} />
      </div>

      <div className="row" style={{ justifyContent: "flex-start", gap: 6, flexWrap: "wrap" }}>
        <span className="chip accent">{exercise.category}</span>
        <span className="chip">{METRIC_LABEL[exercise.metric]}</span>
        {exercise.muscles.map((m) => (
          <span key={m} className="chip">
            {m}
          </span>
        ))}
      </div>

      <div className="section-label">Execution</div>
      <ol className="cues">
        {lib.cues.map((c, i) => (
          <li key={i}>{c}</li>
        ))}
      </ol>

      {rows.length > 0 && (
        <>
          <div className="section-label">Your records</div>
          {rows.map(({ kind, best, superseded }) => (
            <div key={`${best.exerciseId}:${kind}`}>
              <div className="row" style={{ padding: "4px 0" }}>
                <span className="muted">{prKindLabel(kind)}</span>
                <span style={{ fontWeight: 700, color: "var(--gold)" }}>
                  {prText(kind, best.value, best.reps)}
                </span>
              </div>
              {/* A manual entry the logged sets beat — kept visible so the
                  athlete can act on it. Deleting is done on Records. */}
              {superseded.map((pr) => (
                <div key={pr.id} className="row" style={{ padding: "0 0 4px 10px" }}>
                  <span className="faint" style={{ fontSize: 12 }}>
                    {prText(pr.kind, pr.value, pr.reps)} · manual · superseded
                  </span>
                </div>
              ))}
            </div>
          ))}
        </>
      )}
    </Sheet>
  );
}
