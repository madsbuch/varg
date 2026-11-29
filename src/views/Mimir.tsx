import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Chat, ChatItem, Template } from "../types";
import type { SagaView } from "./History";
import type { Tab } from "../App";
import { useApp } from "../lib/app-context";
import {
  answer,
  chatHistory,
  chatItems,
  chatTitle,
  cutOff,
  dismissCut,
  newChat,
  saveCard,
  stop,
  subscribeTurn,
  turnSnapshot,
  withoutChat,
  type Screen,
} from "../lib/mimir";
import { loadMimirSettings, missingSetting } from "../lib/openrouter";
import { openSettings } from "../lib/nav";
import { holdAnswer } from "../lib/answer-service";
import { templatesWith, withoutProgram } from "../lib/programs";
import { uid } from "../lib/store";
import { templateLength, LEVEL_LABEL } from "../lib/catalog";
import { formatSeconds } from "../lib/units";
import { ConfirmSheet } from "../components/ui";
import { IconTrash } from "../components/icons";
import { Markdown } from "../components/Markdown";
import ExerciseAnim from "../components/ExerciseAnim";
import { libraryFor } from "../lib/library";
import { schemeOf } from "../lib/plan";

const STARTERS = [
  "What should I train today?",
  "Plan my week",
  "Build me a new program",
  "Where am I stalling?",
];

/** What the screen shows: the list of chats, or one chat (null: a new one, made on its first message). */
type View = { kind: "list" } | { kind: "chat"; id: string | null };

/* The open chat outlives the tab: coming back to Mímir continues where it was. */
let lastView: View = { kind: "chat", id: null };
function remember(v: View): void {
  lastView = v;
}

/**
 * Mímir, the trainer: chats that set up programs with the owner and
 * recommend what to do from the history. See lib/mimir.ts.
 */
export default function Mimir({ goto, openWorkout }: { goto: (t: Tab, view?: SagaView) => void; openWorkout: (id: string) => void }) {
  const { data, update, read } = useApp();
  const turn = useSyncExternalStore(subscribeTurn, turnSnapshot);
  const programs = data.programs;
  const [view, setViewState] = useState<View>(lastView);
  const setView = (v: View) => {
    remember(v);
    setViewState(v);
  };
  const [draft, setDraft] = useState("");
  const [showPrograms, setShowPrograms] = useState(false);
  const [deleting, setDeleting] = useState<Template | null>(null);
  const [deletingChat, setDeletingChat] = useState<Chat | null>(null);
  const [settings] = useState(loadMimirSettings);
  // Spec: counsel.AGT-1
  const missing = missingSetting(settings);
  const end = useRef<HTMLDivElement>(null);

  const chats = useMemo(() => chatHistory(data), [data]);
  // A chat deleted elsewhere (or never made) is a new one.
  const chat = view.kind === "chat" && view.id !== null ? chats.find((c) => c.id === view.id) : undefined;
  const items = useMemo(() => (chat ? chatItems(data, chat.id) : []), [data, chat]);
  const busyHere = turn.busy !== null && turn.chatId !== null && turn.chatId === chat?.id;
  const failure = turn.failure !== null && turn.failure.chatId === chat?.id ? turn.failure : null;

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [items.length, turn.busy, view.kind]);

  // Spec: counsel.ACT-6
  const open = (target: { screen: Screen } | { workoutId: string }) => {
    if ("workoutId" in target) {
      openWorkout(target.workoutId);
      return;
    }
    const where: Record<Screen, [Tab, SagaView?]> = {
      den: ["home"],
      hunt: ["train"],
      saga: ["history", "sessions"],
      records: ["history", "records"],
      fraedi: ["library"],
      skipan: ["settings"],
    };
    const [tab, saga] = where[target.screen];
    goto(tab, saga);
  };
  // Settings read at the tap: Skipan may have changed them since this screen mounted.
  const run = (chatId: string, text?: string) => answer({ settings: loadMimirSettings(), read, update, open, hold: holdAnswer }, chatId, text);

  const submit = (text: string) => {
    if (!text.trim() || turn.busy !== null || missing !== null) return;
    setDraft("");
    let id = chat?.id;
    if (id === undefined) {
      const made = uid("chat");
      update((d) => newChat(d, made, new Date().toISOString()));
      setView({ kind: "chat", id: made });
      id = made;
    }
    void run(id, text);
  };
  const carryOn = () => {
    if (chat) void run(chat.id);
  };

  return (
    <div className="screen mimir-screen">
      <div className="eyebrow">Mímir · keeper of the well</div>
      <h2 className="screen-title">Trainer</h2>
      <div className="filter-row tight">
        {/* Spec: counsel.CHT-2, counsel.CHT-3 */}
        <button className={`filter-chip ${view.kind === "list" ? "on" : ""}`} aria-pressed={view.kind === "list"} onClick={() => { setView(view.kind === "list" ? { kind: "chat", id: chat?.id ?? null } : { kind: "list" }); }}>
          Chats · {chats.length}
        </button>
        <button className="filter-chip" disabled={view.kind === "chat" && view.id === null} onClick={() => { setView({ kind: "chat", id: null }); }}>
          New chat
        </button>
        <button className={`filter-chip ${showPrograms ? "on" : ""}`} aria-pressed={showPrograms} onClick={() => { setShowPrograms((v) => !v); }}>
          My programs · {programs.length}
        </button>
      </div>

      {showPrograms && (
        <div className="card" style={{ marginTop: 10 }}>
          {programs.length === 0 && <div className="muted">None saved yet</div>}
          {programs.map((p) => (
            <div key={p.id} className="row" style={{ alignItems: "center", padding: "6px 0" }}>
              <button className="link" style={{ flex: 1, textAlign: "left" }} onClick={() => { openWorkout(p.id); }}>
                {p.template.name}
              </button>
              <button className="btn ghost sm" style={{ width: "auto" }} aria-label={`Delete ${p.template.name}`} onClick={() => { setDeleting(p.template); }}>
                <IconTrash />
              </button>
            </div>
          ))}
        </div>
      )}

      {missing !== null && (
        <div className="card" style={{ marginTop: 10 }}>
          <div style={{ color: "var(--danger)" }}>{missing}</div>
          <button className="btn" style={{ marginTop: 10 }} onClick={() => { openSettings("mimir"); }}>
            Skipan → Mímir
          </button>
        </div>
      )}

      {view.kind === "list" ? (
        <div className="mimir-chats">
          {chats.length === 0 && <div className="muted">No chats yet</div>}
          {chats.map((c) => (
            <div key={c.id} className="card row">
              <button className="link chat-title" onClick={() => { setView({ kind: "chat", id: c.id }); }}>
                {chatTitle(data, c)}
              </button>
              <span className="muted" style={{ fontSize: 12 }}>
                {cutOff(c, turn) ? <span style={{ color: "var(--danger)" }}>Cut off · </span> : null}
                {c.createdAt.slice(0, 10)}
              </span>
              <button
                className="btn ghost sm"
                style={{ width: "auto" }}
                aria-label={`Delete ${chatTitle(data, c)}`}
                disabled={turn.chatId === c.id && turn.busy !== null}
                onClick={() => { setDeletingChat(c); }}
              >
                <IconTrash />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className="mimir-chat">
            {items.length === 0 && missing === null && (
              <div className="filter-row" style={{ flexWrap: "wrap" }}>
                {STARTERS.map((s) => (
                  <button key={s} className="filter-chip" onClick={() => { submit(s); }}>{s}</button>
                ))}
              </div>
            )}
            {items.map((row) => (
              <Item
                key={row.id}
                item={row.body}
                find={(id) => templatesWith(programs).find((t) => t.id === id)}
                onSave={(t) => { update((d) => saveCard(d, row.id, t, new Date().toISOString())); }}
                onOpen={openWorkout}
              />
            ))}
            {busyHere && (
              <div className="mimir-busy muted">
                {turn.busy}…
                {/* Spec: counsel.AGT-2 */}
                <button className="link" style={{ marginLeft: 10 }} onClick={stop}>Stop</button>
                {/* Spec: counsel.AGT-5 */}
                {turn.background !== null && <div style={{ color: "var(--danger)", fontSize: 12, marginTop: 4 }}>Stops off screen · {turn.background}</div>}
              </div>
            )}
            {/* Spec: counsel.AGT-4, counsel.AGT-6 */}
            {chat && !busyHere && cutOff(chat, turn) && (
              <div className="persist-error" role="status">
                <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{failure ? failure.text : "Answer cut off"}</div>
                <button className="btn ghost sm" style={{ width: "auto" }} disabled={turn.busy !== null || missing !== null} onClick={carryOn}>
                  {failure ? "Retry" : "Continue"}
                </button>
                <button className="btn ghost sm" style={{ width: "auto" }} onClick={() => { dismissCut(update, chat.id); }}>
                  Leave
                </button>
              </div>
            )}
            <div ref={end} />
          </div>

          <form
            className="mimir-input"
            onSubmit={(e) => {
              e.preventDefault();
              submit(draft);
            }}
          >
            {/* Enter is a new line; only Send sends. */}
            <textarea
              rows={3}
              value={draft}
              placeholder={missing === null ? "Ask Mímir" : `${missing} · Skipan first`}
              disabled={missing !== null}
              onChange={(e) => { setDraft(e.target.value); }}
            />
            <button className="btn primary" style={{ width: "auto" }} disabled={missing !== null || turn.busy !== null || !draft.trim()}>
              Send
            </button>
          </form>
        </>
      )}

      {deleting && (
        <ConfirmSheet
          title={`Delete ${deleting.name}?`}
          message="Sessions you logged with it stay in the Saga."
          confirmLabel="Delete"
          onConfirm={() => { update((d) => withoutProgram(d, deleting.id)); }}
          onClose={() => { setDeleting(null); }}
        />
      )}
      {/* Spec: counsel.CHT-5 */}
      {deletingChat && (
        <ConfirmSheet
          title={`Delete “${chatTitle(data, deletingChat)}”?`}
          message="Programs saved from it stay in the Hunt."
          confirmLabel="Delete"
          onConfirm={() => {
            const id = deletingChat.id;
            update((d) => withoutChat(d, id));
            if (view.kind === "chat" && view.id === id) setView({ kind: "list" });
          }}
          onClose={() => { setDeletingChat(null); }}
        />
      )}
    </div>
  );
}

function Item({ item, find, onSave, onOpen }: {
  item: ChatItem;
  find: (id: string) => Template | undefined;
  onSave: (t: Template) => void;
  onOpen: (id: string) => void;
}) {
  switch (item.kind) {
    case "user":
      return <div className="mimir-msg user">{item.text}</div>;
    case "mimir":
      return <div className="mimir-msg md-msg"><Markdown text={item.text} /></div>;
    case "error":
      return <div className="mimir-msg" style={{ color: "var(--danger)" }}>{item.text}</div>;
    // Spec: counsel.CHT-4
    case "query":
      return <div className="mimir-query">· {item.label}</div>;
    case "program":
      return (
        <ProgramCard template={item.template}>
          {item.saved ? (
            <button className="btn sm" onClick={() => { onOpen(item.template.id); }}>Saved · open in Hunt</button>
          ) : (
            <button className="btn primary sm" onClick={() => { onSave(item.template); }}>
              {item.replaces ? "Save over the old one" : "Save to the Hunt"}
            </button>
          )}
        </ProgramCard>
      );
    // Spec: MIM-11
    case "memory":
      return <div className="mimir-query">{item.forgot ? "· Forgot: " : "· Remembered: "}{item.text}</div>;
    // Spec: MIM-7
    case "exercise":
      return <ExerciseCard exerciseId={item.exerciseId} />;
    case "pick": {
      const t = find(item.templateId);
      if (!t) return <div className="mimir-msg" style={{ color: "var(--danger)" }}>Workout gone · {item.templateId}</div>;
      return (
        <ProgramCard template={t} why={item.why}>
          <button className="btn primary sm" onClick={() => { onOpen(t.id); }}>Open</button>
        </ProgramCard>
      );
    }
  }
}

/** An exercise Mímir created: its animation, as the player will show it, and its cues. */
function ExerciseCard({ exerciseId }: { exerciseId: string }) {
  const { data } = useApp();
  const ex = data.exercises.find((e) => e.id === exerciseId);
  if (!ex) return <div className="mimir-msg" style={{ color: "var(--danger)" }}>Exercise gone · {exerciseId}</div>;
  const guide = libraryFor(ex);
  return (
    <div className="card mimir-card">
      <div className="row" style={{ alignItems: "center", gap: 12 }}>
        <ExerciseAnim anim={guide.anim} size={96} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <strong>{ex.name}</strong>
          <div className="muted" style={{ fontSize: 13 }}>New exercise · {ex.metric.replace("_", " ")} · {ex.muscles.join(", ")}</div>
        </div>
      </div>
      <ul className="mimir-stations">
        {guide.cues.map((c) => <li key={c}>{c}</li>)}
      </ul>
    </div>
  );
}

function ProgramCard({ template: t, why, children }: { template: Template; why?: string; children: ReactNode }) {
  const { data } = useApp();
  const len = templateLength(t);
  const names = useMemo(() => {
    const byId = new Map(data.exercises.map((e) => [e.id, e.name]));
    const name = (id: string) => byId.get(id) ?? id;
    const plan = t.plan;
    switch (plan.kind) {
      case "emom":
        return plan.stations.map((s) => `${name(s.exerciseId)} ${(s.reps ?? s.seconds ?? []).join("/")}${s.seconds ? " s" : ""}`);
      case "forTime":
        return plan.stages.map((s) => s.label);
      case "flow":
        return plan.steps.map((s) => `${name(s.exerciseId)}${s.side ? ` (${s.side})` : ""} ${s.seconds} s`);
      case "ride":
        return plan.segments.map((s) => `${s.label} ${s.seconds !== undefined ? formatSeconds(s.seconds) : `${s.kcal ?? 0} kcal`} · ${s.ftp[0]}–${s.ftp[1]} %`);
      case "interval":
        return plan.stations.map(name);
      case "logged":
        return plan.exercises.map(name);
    }
  }, [t, data.exercises]);
  return (
    <div className="card mimir-card">
      <div className="row">
        <strong style={{ flex: 1 }}>{t.name}</strong>
        <span className="chip gold">{t.branch}</span>
      </div>
      {why && <div style={{ fontSize: 13, marginTop: 6 }}>{why}</div>}
      <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>{schemeOf(t.plan)}</div>
      <div className="workout-card-chips">
        <span className={`chip level-${t.level}`}>{LEVEL_LABEL[t.level]}</span>
        {len && <span className="chip accent">{len.exact ? formatSeconds(len.seconds) : `≈ ${Math.round(len.seconds / 60)} min`}</span>}
      </div>
      {!why && (
        <ol className="mimir-stations">
          {names.map((n, i) => <li key={i}>{n}</li>)}
        </ol>
      )}
      <div style={{ marginTop: 10 }}>{children}</div>
    </div>
  );
}
