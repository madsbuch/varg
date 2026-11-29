import type { Exercise, Template } from "../types";
import { exerciseGear, libraryFor } from "../lib/library";
import { templateGear } from "../lib/gear";
import { emomSeconds, LEVEL_LABEL } from "../lib/catalog";
import { formatSeconds } from "../lib/units";
import { emomRoundsTarget } from "../lib/wod";
import { MusicPicker } from "./MusicPicker";
import ExerciseAnim from "./ExerciseAnim";
import { ConfirmSheet, Sheet } from "./ui";
import { useState } from "react";
import { emomOf, flowOf, forTimeOf, intervalOf, isGuided, planExercises, schemeOf, templateExerciseIds } from "../lib/plan";

export function WorkoutDetails({ template, exercises, onStart, onClose, onDelete }: {
  template: Template;
  exercises: Exercise[];
  onStart: () => void;
  onClose: () => void;
  /** Delete the program: the owner's, like every program (Mímir writes them). */
  onDelete?: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const byId = new Map(exercises.map(ex => [ex.id, ex]));
  // Keep every slot, including repeated movements and missing exercises.
  // A flow lists its steps — each pose with its own time and side.
  // An EMOM lists its warm-up, then its stations, each with its target.
  const emom = emomOf(template);
  const warmupCount = emom?.warmup?.length ?? 0;
  // Guided plans list every slot in running order; for time, ride and
  // logged list each exercise once.
  const ids = isGuided(template.plan) ? planExercises(template.plan) : templateExerciseIds(template);
  const emomSub = (i: number): string => {
    if (!emom) return "";
    const w = emom.warmup?.[i];
    if (w) return `${w.seconds} s · `;
    const st = emom.stations[i - warmupCount];
    return st ? `${emomRoundsTarget(st)}${st.focus ? ` · ${st.focus}` : ""} · ` : "";
  };
  const stations = ids.map(id => byId.get(id));
  const missing = stations.some(ex => !ex);
  const plan = intervalOf(template);
  const forTime = forTimeOf(template);
  const flow = flowOf(template);
  const kit = templateGear(template, (id) => exerciseGear(id, exercises));

  return (
    <Sheet title={template.name} onClose={onClose}>
      <span className="row" style={{ gap: 6, justifyContent: "flex-start", flexWrap: "wrap" }}>
        <span className="chip gold">{template.branch}</span>
        <span className={`chip level-${template.level}`}>{LEVEL_LABEL[template.level]}</span>
      </span>
      <p className="muted">{template.description}</p>
      <div className="card gear-card">
        <h3 style={{ fontSize: 15 }}>What you need</h3>
        {kit.length === 0
          ? <p className="muted" style={{ margin: "8px 0 0" }}>Bodyweight only</p>
          : <ul className="gear-list">
              {kit.map(g => (
                <li key={g.id}>
                  <span>{g.label}</span>
                  {g.detail && <span className="gear-detail">{g.detail}</span>}
                </li>
              ))}
            </ul>}
      </div>
      <div className="card">
        <h3 style={{ fontSize: 15 }}>The workout</h3>
        <p style={{ margin: "8px 0 0" }}>{schemeOf(template.plan)}</p>
        {plan && <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
          Follow the stations below {plan.rounds === 1 ? "once" : `for ${plan.rounds} rounds`}.
          {plan.rest > 0
            ? ` Rest ${plan.rest} seconds between stations, including between rounds. No rest after the final station.`
            : " Move straight to the next station, with no rest."}
        </p>}
        {emom && <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
          {formatSeconds(emomSeconds(emom))} in all.
          {warmupCount > 0 ? ` Warm up first, ${warmupCount} movements back to back.` : ""}
          {` Then a new station at the top of every minute, ${emom.stations.length} stations, ${emom.rounds === 1 ? "once" : `${emom.rounds} rounds`}.`}
          {" Do the reps for that round, then rest until the minute ends. Timed stations show their rest by themselves."}
        </p>}
        {flow && <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
          A guided flow of {flow.steps.length} poses, each held for its own time. Between
          poses you get {flow.transition} seconds to move while the voice names the next one,
          with form cues on screen; one-sided poses are done left, then right.
        </p>}
        {forTime && <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
          For time: the clock runs from the start until the last stage is done.
          {forTime.stages.length > 1
            ? ` Tap Done as you finish each of the ${forTime.stages.length} stages (split the reps however you like) and your time for each one is saved.`
            : " Split the reps however you like, and tap Finish when the last one is done."}
          {" "}Your best completed time is the one to beat.
        </p>}
      </div>

      <MusicPicker template={template} />

      <div className="section-label">{plan ? "Stations in each round" : emom ? (warmupCount > 0 ? "Warm-up, then one station a minute" : "One station a minute") : forTime ? "Movements" : flow ? "Poses" : "Exercise sequence"}</div>
      <ol className="workout-stations">
        {stations.map((ex, i) => {
          const guide = ex ? libraryFor(ex) : null;
          return (
            <li key={`${i}-${ids[i] ?? "missing"}`}>
              <span className="workout-station-number">{emom ? (i < warmupCount ? "W" : i - warmupCount + 1) : i + 1}</span>
              {ex && guide ? <details className="workout-station">
                <summary>
                  <ExerciseAnim anim={guide.anim} size={62} mirror={flowMirror(guide.side, flow?.steps[i]?.side)} />
                  <span>
                    <strong>{ex.name}{flow?.steps[i]?.side ? ` · ${flow.steps[i].side}` : ""}</strong>
                    <span className="sub">
                      {plan ? `${plan.work} s work · ` : ""}
                      {emomSub(i)}
                      {flow?.steps[i] ? `${flow.steps[i].seconds} s · ` : ""}
                      View form cues
                    </span>
                  </span>
                </summary>
                <ul className="workout-cues">{guide.cues.map(cue => <li key={cue}>{cue}</li>)}</ul>
              </details> : <span style={{ color: "var(--danger)" }}>Exercise unavailable. Update the app to restore it.</span>}
            </li>
          );
        })}
      </ol>
      {missing && <p style={{ color: "var(--danger)" }}>This workout cannot start until all its exercises are available.</p>}
      <div className="workout-start">
        <button className="btn primary" style={{ width: "100%" }} disabled={missing} onClick={onStart}>
          {plan || flow || emom ? "Start guided" : forTime ? "Start the clock" : "Start workout"}
        </button>
      </div>
      {onDelete && (
        <button className="link faint workout-delete" onClick={() => { setDeleting(true); }}>
          Delete program
        </button>
      )}
      {deleting && onDelete && (
        <ConfirmSheet
          title={`Delete ${template.name}?`}
          message="Sessions you logged with it stay in the Saga."
          confirmLabel="Delete"
          onConfirm={onDelete}
          onClose={() => { setDeleting(false); }}
        />
      )}
    </Sheet>
  );
}

/** Mirror a one-sided pose's thumbnail when its step is the side not drawn. */
function flowMirror(drawn: "left" | "right" | undefined, side: "left" | "right" | undefined): boolean {
  return drawn !== undefined && side !== undefined && drawn !== side;
}
