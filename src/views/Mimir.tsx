import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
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
import { openSettings, requestLore } from "../lib/nav";
import { thesisVersions } from "../lib/thesis";
import { goalVersions, measureLabel } from "../lib/goals";
import { useIncremental } from "../components/Incremental";
import { holdAnswer } from "../lib/answer-service";
import { templatesWith } from "../lib/programs";
import { uid } from "../lib/store";
import { templateLength, LEVEL_LABEL } from "../lib/catalog";
import { formatRelative, formatSeconds } from "../lib/units";
import { ConfirmSheet } from "../components/ui";
import { IconChats, IconPlus, IconSend, IconStop, IconTrash, IconWell } from "../components/icons";
import { Markdown } from "../components/Markdown";
import ExerciseAnim from "../components/ExerciseAnim";
import { libraryFor } from "../lib/library";
import { BackButton, ScreenHeader } from "../components/ScreenHeader";
import { dayLabel, entryTemplate, isDone } from "../lib/calendar";
import { schemeOf } from "../lib/plan";

const STARTERS = [
  "What should I train today?",
  "Plan my week",
  "Build me a new program",
  "Where am I stalling?",
];

/**
 * Keep the focus in the composer when its button is pressed. Taking it
 * away closed the keyboard on the press; the layout jumped as it went (the
 * tab bar came back), and the tap missed the button: the first Send only
 * closed the keyboard. Now the keyboard stays up and the first tap sends.
 */
const keepFocus = (e: { preventDefault: () => void }) => { e.preventDefault(); };

/** What the screen shows: the list of chats, or one chat (null: a new one, made on its first message). */
type View = { kind: "list"; back: string | null } | { kind: "chat"; id: string | null };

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
  const [deletingChat, setDeletingChat] = useState<Chat | null>(null);
  const [settings] = useState(loadMimirSettings);
  // Spec: counsel.AGT-1
  const missing = missingSetting(settings);
  const end = useRef<HTMLDivElement>(null);

  const chats = useMemo(() => chatHistory(data), [data]);
  // A chat deleted elsewhere (or never made) is a new one.
  const chat = view.kind === "chat" && view.id !== null ? chats.find((c) => c.id === view.id) : undefined;
  const items = useMemo(() => (chat ? chatItems(data, chat.id) : []), [data, chat]);
  // A long chat draws its newest messages, and earlier ones as the owner
  // scrolls up to them: drawing hundreds of answers at once made it slow to open.
  const { shown, sentinel } = useIncremental(items.length, chat?.id ?? null, 40);
  const visible = items.slice(items.length - shown);
  // Earlier messages drawn above: keep the ones on screen where they were.
  // The browser's own scroll anchoring does nothing at the very top, where
  // the loader fires, so a fling to the top would load the whole chat.
  const thread = useRef<HTMLDivElement>(null);
  const before = useRef<{ first: string | undefined; height: number }>({ first: undefined, height: 0 });
  const firstId = visible[0]?.id;
  useLayoutEffect(() => {
    const el = thread.current;
    if (!el) return;
    const was = before.current;
    const prepended = was.first !== undefined && firstId !== was.first && visible.some((r) => r.id === was.first);
    if (prepended) el.scrollTop += el.scrollHeight - was.height;
    before.current = { first: firstId, height: el.scrollHeight };
  });
  const busyHere = turn.busy !== null && turn.chatId !== null && turn.chatId === chat?.id;
  const failure = turn.failure !== null && turn.failure.chatId === chat?.id ? turn.failure : null;

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [items.length, turn.busy, view.kind]);
  // The keyboard coming up shrinks the thread: keep the newest message in view.
  useEffect(() => {
    const vv = typeof window === "undefined" ? undefined : window.visualViewport;
    if (!vv) return;
    const keep = () => { end.current?.scrollIntoView({ block: "end" }); };
    vv.addEventListener("resize", keep);
    return () => { vv.removeEventListener("resize", keep); };
  }, []);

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
      form: ["history", "form"],
      records: ["history", "records"],
      lore: ["history", "lore"],
      thesis: ["history", "lore"],
      documents: ["history", "lore"],
      skipan: ["settings"],
    };
    if (target.screen === "thesis" || target.screen === "documents") requestLore({ page: target.screen });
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

  // The composer grows with what is typed, up to six lines, then scrolls.
  const rows = Math.min(6, Math.max(1, draft.split("\n").length));
  const listing = view.kind === "list";
  const lastChatId = view.kind === "list" ? view.back : view.id;
  const heading = listing ? "Chats" : chat ? chatTitle(data, chat) : "New chat";

  return (
    <div className="screen mimir-screen">
      <ScreenHeader
        eyebrow="Mímir"
        title={heading}
        leading={listing ? <BackButton label="Back to the chat" onBack={() => { setView({ kind: "chat", id: lastChatId ?? null }); }} /> : undefined}
      >
        {/* Spec: counsel.CHT-2, counsel.CHT-3 */}
        {!listing && (
          <button className="head-btn mimir-icon" aria-label="Chats" onClick={() => { setView({ kind: "list", back: lastChatId }); }}>
            <IconChats />
          </button>
        )}
        <button
          className="head-btn mimir-icon"
          aria-label="New chat"
          disabled={!listing && view.id === null}
          onClick={() => { setView({ kind: "chat", id: null }); }}
        >
          <IconPlus />
        </button>
      </ScreenHeader>

      {missing !== null && (
        <button className="mimir-setup" onClick={() => { openSettings("mimir"); }}>
          <span>{missing}</span>
          <span className="mimir-setup-go">Skipan → Mímir ›</span>
        </button>
      )}

      {listing ? (
        <div className="mimir-chats">
          {chats.length === 0 && <div className="mimir-empty-line">No chats yet</div>}
          {chats.map((c) => (
            <div key={c.id} className={`mimir-chat-row ${c.id === lastChatId ? "on" : ""}`}>
              <button className="mimir-chat-open" onClick={() => { setView({ kind: "chat", id: c.id }); }}>
                <span className="mimir-chat-title">{chatTitle(data, c)}</span>
                <span className="mimir-chat-when">
                  {cutOff(c, turn) && <span className="mimir-cut">Cut off · </span>}
                  {formatRelative(c.createdAt)}
                </span>
              </button>
              <button
                className="head-btn mimir-icon sm"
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
          <div className="mimir-thread" ref={thread}>
            {items.length === 0 && (
              <div className="mimir-welcome">
                <div className="mimir-welcome-mark" aria-hidden><IconWell /></div>
                <div className="mimir-welcome-title">Ask your trainer</div>
                <div className="mimir-welcome-sub">Programs · what to train · records</div>
                {missing === null && (
                  <div className="mimir-starters">
                    {STARTERS.map((s) => (
                      <button key={s} className="mimir-starter" onClick={() => { submit(s); }}>
                        <span>{s}</span>
                        <span aria-hidden className="mimir-starter-go">›</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {sentinel}
            {visible.map((row) => (
              <Item
                key={row.id}
                item={row.body}
                find={(id) => templatesWith(programs).find((t) => t.id === id)}
                onSave={(t) => { update((d) => saveCard(d, row.id, t, new Date().toISOString())); }}
                onOpen={openWorkout}
                onOpenThesis={(id) => { requestLore({ page: "thesis-version", id }); goto("history", "lore"); }}
                onOpenDen={() => { goto("home"); }}
              />
            ))}
            {busyHere && (
              <div className="mimir-busy" role="status">
                <span className="mimir-dots" aria-hidden><i /><i /><i /></span>
                <span className="mimir-busy-label">{turn.busy}</span>
                {/* Spec: counsel.AGT-5 */}
                {turn.background !== null && <div className="mimir-busy-warn">Stops off screen · {turn.background}</div>}
              </div>
            )}
            {/* Spec: counsel.AGT-4, counsel.AGT-6 */}
            {chat && !busyHere && cutOff(chat, turn) && (
              <div className="mimir-cutoff" role="status">
                <div className="mimir-cutoff-text">{failure ? failure.text : "Answer cut off"}</div>
                <div className="mimir-cutoff-actions">
                  <button className="btn sm" disabled={turn.busy !== null || missing !== null} onClick={carryOn}>
                    {failure ? "Retry" : "Continue"}
                  </button>
                  <button className="btn ghost sm" onClick={() => { dismissCut(update, chat.id); }}>
                    Leave
                  </button>
                </div>
              </div>
            )}
            <div ref={end} />
          </div>

          <form
            className="mimir-composer"
            onSubmit={(e) => {
              e.preventDefault();
              submit(draft);
            }}
          >
            <div className="mimir-composer-box">
              {/* Enter is a new line; only Send sends. */}
              <textarea
                rows={rows}
                value={draft}
                placeholder={missing === null ? "Ask Mímir" : `${missing} · Skipan first`}
                disabled={missing !== null}
                onChange={(e) => { setDraft(e.target.value); }}
              />
              {/* While Mímir answers here, Send is Stop (Spec: counsel.AGT-2). */}
              {busyHere ? (
                <button type="button" className="mimir-send stop" aria-label="Stop" onMouseDown={keepFocus} onClick={stop}>
                  <IconStop />
                </button>
              ) : (
                <button className="mimir-send" aria-label="Send" onMouseDown={keepFocus} disabled={missing !== null || turn.busy !== null || !draft.trim()}>
                  <IconSend />
                </button>
              )}
            </div>
          </form>
        </>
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
            if (view.kind === "chat" && view.id === id) setView({ kind: "list", back: null });
          }}
          onClose={() => { setDeletingChat(null); }}
        />
      )}
    </div>
  );
}

function Item({ item, find, onSave, onOpen, onOpenThesis, onOpenDen }: {
  item: ChatItem;
  find: (id: string) => Template | undefined;
  onSave: (t: Template) => void;
  onOpen: (id: string) => void;
  onOpenThesis: (versionId: string) => void;
  onOpenDen: () => void;
}) {
  switch (item.kind) {
    case "user":
      return <div className="mimir-msg user">{item.text}</div>;
    case "mimir":
      return <div className="mimir-msg md-msg"><Markdown text={item.text} /></div>;
    case "error":
      return <div className="mimir-msg error">{item.text}</div>;
    // Spec: counsel.CHT-4
    case "query":
      return <div className="mimir-query">{item.label}</div>;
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
    // Spec: CAL-2
    case "calendar":
      return <CalendarCard entryIds={item.entryIds} />;
    // Spec: THS-3
    case "thesis":
      return <ThesisCard versionId={item.versionId} onOpen={onOpenThesis} />;
    // Spec: GOL-4
    case "goal":
      return <GoalCard goalId={item.goalId} onOpen={onOpenDen} />;
    // Spec: MIM-11
    case "memory":
      return <div className="mimir-query">{item.forgot ? "Forgot · " : "Remembered · "}{item.text}</div>;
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

/** A thesis version Mímir wrote: its title, its number, and the way to read it. */
function ThesisCard({ versionId, onOpen }: { versionId: string; onOpen: (id: string) => void }) {
  const { data } = useApp();
  const all = thesisVersions(data);
  const v = all.find((x) => x.id === versionId);
  if (!v) return <div className="mimir-query">Thesis version gone</div>;
  const current = all[all.length - 1]?.id === v.id;
  return (
    <div className="card mimir-card mimir-thesis">
      <div className="mimir-plan-head">Thesis · v{v.n}{current ? "" : " · since replaced"}</div>
      <div className="mimir-thesis-title">{v.title}</div>
      {v.reason !== undefined && <div className="muted" style={{ fontSize: 13 }}>{v.reason}</div>}
      <button className="btn sm" style={{ marginTop: 10 }} onClick={() => { onOpen(v.id); }}>Read</button>
    </div>
  );
}

/** A weekly goal Mímir set: its counters, from when, and the way to the Den's count. */
function GoalCard({ goalId, onOpen }: { goalId: string; onOpen: () => void }) {
  const { data } = useApp();
  const all = goalVersions(data);
  const g = all.find((x) => x.id === goalId);
  if (!g) return <div className="mimir-query">Weekly goal gone</div>;
  const replaced = all.some((x) => x.n > g.n && x.from <= g.from);
  return (
    <div className="card mimir-card mimir-plan">
      <div className="mimir-plan-head">Weekly goal · v{g.n} · from {dayLabel(g.from)}{replaced ? " · since replaced" : ""}</div>
      {g.targets.length === 0 && <div className="muted" style={{ fontSize: 13 }}>No weekly goal</div>}
      {g.targets.map((t) => (
        <div key={t.label} className="mimir-plan-row">
          <span className="mimir-plan-day">{t.label}</span>
          <span className="mimir-plan-what">
            {t.goal}{t.measure.kind === "zoneMinutes" ? " min" : ""}{t.cap !== undefined ? ` · max ${t.cap}` : ""}
            <span className="muted"> · {measureLabel(t.measure)}</span>
          </span>
        </div>
      ))}
      {g.targets.length > 0 && <button className="btn sm" style={{ marginTop: 10 }} onClick={onOpen}>This week</button>}
    </div>
  );
}

/** Days Mímir planned: each entry as it is on the calendar now (moved, done or removed since). */
function CalendarCard({ entryIds }: { entryIds: string[] }) {
  const { data } = useApp();
  const rows = entryIds.map((id) => data.calendar.find((e) => e.id === id));
  const live = rows.filter((e) => e !== undefined).sort((a, b) => a.date.localeCompare(b.date));
  const gone = rows.length - live.length;
  return (
    <div className="card mimir-card mimir-plan">
      <div className="mimir-plan-head">Planned · {live.length} {live.length === 1 ? "day" : "days"}</div>
      {live.map((e) => (
        <div key={e.id} className="mimir-plan-row">
          <span className="mimir-plan-day">{dayLabel(e.date)}</span>
          <span className="mimir-plan-what">
            {entryTemplate(data.programs, e)?.name ?? "Program gone"}
            {e.note !== undefined && <span className="muted"> · {e.note}</span>}
          </span>
          {isDone(data, e) && <span className="chip accent">Done</span>}
        </div>
      ))}
      {gone > 0 && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>{gone} since removed</div>}
    </div>
  );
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
