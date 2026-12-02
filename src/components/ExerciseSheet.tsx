/**
 * One exercise, how to do it: its animation, its cues, what it trains and
 * the owner's records in it. The Lore's exercise library and a logged
 * session's exercise cards open the same sheet.
 */
import type { Exercise } from "../types";
import { useApp } from "../lib/app-context";
import { libraryFor } from "../lib/library";
import { collapsePRs, prKindLabel } from "../lib/prs";
import ExerciseAnim from "./ExerciseAnim";
import { Sheet } from "./ui";
import { formatSeconds, kmFromMeters, roundW } from "../lib/units";

export const METRIC_LABEL: Record<Exercise["metric"], string> = {
  weight_reps: "kg × reps",
  reps: "reps",
  time: "time",
  distance_time: "km + time",
};

export function ExerciseSheet({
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
