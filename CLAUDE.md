# Working on Varg

Varg is a rugged, offline-first, military-style workout tracker. Tauri 2 ·
Bun · TypeScript · React 18, targeting Android. All storage is one on-device
SQLite file owned by Rust, through Diesel (`src-tauri/store`); the app reaches
it over Tauri commands (localStorage and IndexedDB when run as a plain web
page).

Read [README.md](README.md) for what the app does. This file is about how to
change it.

---

## Core philosophy: programs are authored by Mímir

**Workout programs are not built by the user in a form, and they no longer
ship in the code. They are written by Mímir, the trainer inside the app, and
kept on the device as the owner's programs (Spec: MIM-5).** The workouts that
used to ship built in were moved into every phone's programs once
([`src/db/first-programs.json`](src/db/first-programs.json), frozen, and the
migration generated from it); Mímir edits them like any other. A coding
agent changes the players, the template format, the rules and the built-in
exercises; it does not add programs.

When the owner wants a new workout, the request arrives as prose — "20 sec
situps, cardio, pushups… 10 seconds of rest, 3 rounds" — and Mímir turns it
into a `Template`, creating whatever exercise it lacks along the way, with an
animation and cues of its own (Spec: MIM-7).

This is a deliberate choice, not a missing feature. It has consequences that
should shape what you build:

- **Do not propose or build in-app program editing by hand.** No template
  editors, no "create your own workout" forms, no program builders. This
  direction has been considered and rejected. Programs on the device come
  from Mímir (see below), never from a form. The Hunt screen starts existing
  templates. There are no ad-hoc interval or empty-session builders, and no
  training splits (removed in migration `0001_drop_splits`; the owner never
  used them).
- **The prose request is the spec.** Match it exactly: station order, work
  and rest seconds, round count, and any alternation the owner describes. If
  the arithmetic in the request does not come out (a stated total that is ten
  seconds off, say), implement what was asked, then say so plainly — do not
  silently round the workout to make the numbers pretty.
- **Content quality is the rules' job, not a reviewer's.** Nobody is going
  to open a form and notice that Air Squat is demonstrating a push-up. Every
  program Mímir writes passes `templateProblems`, and every animation it
  authors passes `motionProblems` ([`src/lib/motion-check.ts`](src/lib/motion-check.ts)),
  before anything is saved. A rule you would want a reviewer to check goes
  into one of those two.
- **Fail loudly, never silently.** A program that builds green and runs wrong
  on the phone is the worst outcome, because the only person who finds out is
  mid-workout with a barbell. Prefer a hard error at build or startup over a
  degraded runtime path. `startFromTemplate` refusing to launch a circuit
  whose stations do not all resolve is the pattern to follow.

### The template format, and built-in exercises

Programs are Mímir's to write; this is the format it writes and the players
run. When you change it, change Mímir's prompt in `mimir.ts` in the same
change: it is the model's only manual.

1. A built-in exercise is added to `EX` and `seedExercises()` in
   [`src/lib/seed.ts`](src/lib/seed.ts). Ids are permanent — they are foreign
   keys in the user's database. Never rename or reuse one.
2. Add an animation to `MOTIONS` in
   [`src/lib/exercise-motion.ts`](src/lib/exercise-motion.ts) and
   an entry with cues to `LIB` in [`src/lib/library.ts`](src/lib/library.ts).
   Every built-in exercise must have its own — the category fallback exists
   for user-created exercises only, and demonstrating the wrong movement is a
   bug, not a graceful degradation.
   The `LIB` entry also declares the exercise's `gear` from `GEAR` in
   [`src/lib/gear.ts`](src/lib/gear.ts) (`[]` for bodyweight): every
   workout card's "What you need" list is derived from it. A template
   adds only what no exercise implies (`gear.extra`: Murph's vest) and the
   specifics of its prescription (`gear.detail`: kettlebell "24/16 kg").
3. A `Template` is its card (`name`,
   `branch`, `description`, `level`, `music`, optional `gear`) and one
   `plan`, whose `kind` picks the player ([`src/lib/schema.ts`](src/lib/schema.ts),
   `PlanSchema`). Nothing is stored twice: the exercises are the ones the
   plan names (`planExercises` in [`src/lib/plan.ts`](src/lib/plan.ts)), and
   interval, EMOM and flow plans have their scheme computed from their
   numbers (`schemeOf`), with an optional `note` appended ("both sides");
   for time, ride and logged plans carry their own `scheme`. A plan of
   kind `interval` (its `stations` in order, `work`, `rest`, `rounds`)
   launches the guided interval player. A fixed amount of work scored by
   time ("— for time") is kind `forTime` with `stages`: starting it
   launches the for-time player (stopwatch, one Done per stage, splits
   and best time). Each stage's label must state the reps or distance it
   logs. An EMOM (every minute on the minute) is kind `emom`: the
   stations in order, each owning one `minute`, `rounds`, and an optional
   timed `warmup` run back to back first. A station prescribes `reps`
   or `seconds` as ONE FIXED COUNT PER ROUND, never a range ("8-12
   burpees" is not something to do mid-set): burpees 8, 10, 12 is
   `reps: [8, 10, 12]`, `perSide` adds "· 8 per leg". There is no Done
   button (the owner does not want one): a rep station shows its target
   all minute, a timed one shows rest by itself once its seconds have
   run. The minute is one player step, so the boundaries are fixed by the
   clock; rest inside it is a phase (`emomPhase` in `wod.ts`), never a
   timer of its own. A yoga class — every pose its own hold, one-sided poses left
   then right — is kind `flow`: `steps` and a `transition` (seconds to move
   between poses): the guided player names each next pose as the move
   begins and shows its cues. A one-sided pose needs `side` declared on its `LIB`
   entry (which side the animation draws) so the player mirrors the right
   one. Kind `logged` (its `exercises`) opens as a logged session; its
   optional `targets` prescribe each exercise's sets (one fixed count per
   set in what the metric counts, kg for a weighted lift), and the session
   starts with one set per target. Each set shows its target and the owner
   writes what was actually done beside it, with a comment if there is one
   (`WorkoutSet.target`, `note`; `lib/targets.ts`). There is no tick: a set
   is done once it holds numbers, a miss included (it is real work; the
   target shows it fell short). Prescribed sets left empty are kept as not
   done. Every
   template has a `level` (beginner / intermediate / advanced — how hard
   it is to start with); for time and logged plans, and rides whose length
   cannot be computed (kcal blocks, the free ride), carry `estimateMinutes`:
   the typical finishing time the library's length filter and cards use.
   An indoor-bike session is kind `ride` with
   `segments`: each targets a % of FTP (the rider's FTP lives in
   Settings, so watts follow it) and ends on `seconds` or on `kcal` —
   exactly one. A segment with `hrZone` (1-5) is steered by the chest strap
   against the rider's Garmin heart-rate zones (Skipan) instead; its `ftp`
   is only where to start. It is timed, at least 3 minutes (heart rate
   lags), and its scheme says "heart-rate zone N". Such a ride refuses to
   start without zones or a paired strap. Any kcal segment makes it a race (`race: true`), scored by
   total time. A ride whose music should follow the effort sets `intensity`
   (1 low, 2 mid, 3 peak) on every segment and `music.set`: its default
   song set from the library in [`src/lib/songs.ts`](src/lib/songs.ts).
   A set is a family written to belong together (Techno, Jazz house,
   Anthems), with built-in songs per intensity; a ride plays one set so
   it never lurches from jazz to hardcore, rotating its songs (the n-th
   stretch at an intensity plays the n-th song, offset per ride). The
   owner picks the set per workout, shuffles sets, or ticks songs by
   hand (`music-choice.ts`, the workout page's Music picker): a
   soundtrack choice, not program authoring. He also makes his own songs
   in the Music library (Saga → Lore), giving only name, set, intensity, sound
   and lyrics; tempo, key and the kick on every beat come from the set,
   because the mixer needs them. Built-in songs are authored in code with
   permanent ids. A neural beat tracker (Beat This!, bundled as ONNX, see
   the Beat model note below) finds each song's beats and downbeats once
   it is composed (`song-loops.ts`), 16 steady bars from a downbeat
   become its loop (`beatgrid.ts`): the loudest for low and mid songs,
   the one starting on the biggest drop for peak songs, so a hard block
   opens on a drop. The mixer (`mixer.ts`) lands each stretch's song with
   bar 1 on the block's first beat, crossfading DJ-style over the 3-2-1
   countdown and no longer: the incoming song plays its own lead-up (a
   peak song's build) under the outgoing one with its low end held back
   by a high-pass, and drops its kick and bass on the one, so two kicks
   never clash. Suno masters close to full scale and a crossfade sums two
   songs, so every song is trimmed to its intensity's level (`LEVEL_DB`,
   Peak a step above Low) and a limiter ends the music chain: never let
   the music play at the song's own level. The ride's first song starts with the 10 s lead-in, its
   bar 1 on Go, kick and bass cut for the 3-2-1 and dropped on Go. When
   the loop rules change, bump `LOOP_RULES` in `song-loops.ts`: songs are
   analysed again in the background. Every
   timed block must be whole bars at every set's tempos (20 s → a
   multiple of 12 BPM), since any set can be picked for any adaptive
   ride. A song the beat model cannot loop is a red line in the player,
   never off-beat music.
4. Run `bun run build && bun run check:content`. The content check holds the
   built-in exercises and songs, and the first programs, to the rules. It
   asserts that every built-in exercise has its own animation, that no
   template references an exercise that does not exist, that an interval's note promises nothing the guided player
   cannot enforce — no metres, no AMRAP, no rep
   counts — that the interval itself is within sane bounds, that every
   for-time stage prescribes the amount its exercise's metric measures and
   says so in its label, that a template's gear details name gear the
   workout actually uses, that an EMOM's stations prescribe what their
   exercise counts, one whole count per round, with its warm-up on the
   music's bar grid, that a flow's sides are paired, that every template has
   a length (computed or estimated), and that every metric has a declared PR
   direction. The template's shape itself (one plan kind, whole numbers,
   known values) is the schema's and the type checker's job.
5. Existing installs get *new* built-in exercises through `mergeBuiltIns`,
   which the database loader (`src/db/rust.ts`) applies on every open.
   Without that they would never see them, because their database was seeded
   on first launch and never again. Read the next section before touching a
   built-in exercise that already ships.

### Mímir, the in-app trainer

Mímir (the Mímir tab, [`src/lib/mimir.ts`](src/lib/mimir.ts),
[`src/views/Mimir.tsx`](src/views/Mimir.tsx)) is a chat with an LLM through
OpenRouter ([`src/lib/openrouter.ts`](src/lib/openrouter.ts); key and model in
Skipan → Mímir: the owner's own key, any OpenRouter model that calls
tools, chosen from OpenRouter's full list, no default). It does two jobs:
set up programs with the owner, and recommend workouts from the history,
records, Garmin readiness and the library.

Mímir is Varg's adoption of **Counsel**, a shared spec part from
[madsbuch/spec-repo](https://github.com/madsbuch/spec-repo), copied into
[`.spec/counsel`](.spec/counsel) and recorded in `.spec/index.json`
(`imports`: the commit, git's tree id, and the values Varg sets: the
profession is "Mímir"). Varg's own decisions about it are in
[`.spec/mimir.json`](.spec/mimir.json). Code that meets a requirement cites
it (`// Spec: counsel.ACT-4`); `scripts/spec.test.ts` fails on an edited
copy or a citation of an id the spec lacks, and `scripts/counsel.test.ts`
on a constant that drifts from its named value (`MAX_STEPS` is
`counsel.max-steps`). Never edit `.spec/counsel` by hand: change it in
spec-repo, then `node ../spec-repo/scripts/import.mjs counsel` from here,
and reconcile what changed.

- **Reading and changing.** Mímir reads through read tools that cannot
  write (no SQL). It changes the app only through its actions in
  `mimir.ts`, which are the same pure functions the screens use
  (`withProgram`): a program the owner asked for is saved at once
  (`save_program`); one Mímir thinks of itself is a card with Save
  (`propose_program`) and waits for the owner's tap. `open` shows a screen
  or a workout.
- **Chats.** Each conversation is a chat of its own (`AppData.mimir.chats`;
  items and messages carry their `chatId`); the model sees only that chat's
  messages. Every message, tool call and result is kept, with the model
  that wrote each answer; only what is *sent* is trimmed. A turn writes as
  it goes (each step's answer with its tool results in one change), so a
  Stop keeps what was done and the stored history is always one the model
  can continue from. A chat is marked `answering` while an answer runs:
  still marked at launch, or after a failure, it shows as cut off with
  Continue. At most `MAX_STEPS` tool calls per answer, then it answers with
  what it found.
- **Off screen.** While an answer runs, a foreground service holds the app
  out of Android's cache freezer (`AnswerService` in
  [`plugins/varg-system`](src-tauri/plugins/varg-system), started from
  `answer-service.ts`; its notification reads "Varg — Mímir · Answering"): without
  it, switching to another app froze the process and killed the request to
  OpenRouter. The WebView's own JavaScript may still pause off screen; the
  request survives, and the answer carries on when Varg is back. An answer
  that fails anyway after Varg went off screen continues by itself, once,
  when Varg returns (MIM-14); only a failure on screen shows with Retry.

- **Memories.** Short notes about the owner (an injury, a preference, a
  goal) that every chat shares, Varg's own (Spec: MIM-9 to MIM-13; not in
  Counsel). Every chat's instructions list them with their ids. They are
  integrated, not a command: Mímir calls `remember` on its own whenever the
  owner says something worth knowing later, and `forget` when one is no
  longer true or the owner asks; each shows in the chat as a quiet
  "Remembered" / "Forgot" line. Skipan →
  Mímir lists them, each deletable once confirmed. At most `MAX_MEMORIES`,
  each at most `MEMORY_LENGTH` characters (`mimir.memories`,
  `mimir.memory-length`). Stored in `mimir_memories`
  (`AppData.mimir.memories`). Only memories carry over between chats, never
  messages.
- **One rulebook.** Every template rule lives in
  [`src/lib/template-check.ts`](src/lib/template-check.ts) (`templateProblems`).
  check:content runs it over the first programs; Mímir runs it over every
  program it writes (problems go back to the model to fix, never to the
  owner); the Hunt runs it again before any program starts. Add a new rule
  there, not in check:content.
- **A session keeps its program.** Every session a program starts stores
  that program as it was started (`Session.program`, the `sessions.program`
  column, converted like programs when the template shape changes), so a
  program Mímir changes or deletes later never rewrites what was done. The
  session sheet reads it, best times compare only runs of the same plan
  (`ranPlan`), and `get_history` gives Mímir the scheme as run and whether the
  program has changed since. Sessions logged before it have none and fall
  back to the current program.
- **Every program is Mímir's to edit.** `save_program` with `replaces`
  changes any program, the former built-ins included; the id stays, so the
  history stays with it, and the program's branch and music profile are kept
  where the model gives none. `get_program` reads one in full first.
- **Exercises Mímir creates.** `create_exercise` makes an exercise the
  catalogue lacks, without asking first whenever a program the owner asked
  for needs it (the request covers it; the catalogue is not a limit): name, category, metric, muscles, cues, gear and an
  animation (`Exercise.guide`: key poses on the shared skeleton, the
  `MotionSchema`). The animation must pass `motionProblems`: the rules the
  built-ins' animation tests hold (reach, stage, ground, seamless loop, no
  snapping joints). Nothing is saved otherwise. The check samples the loop
  a thousand times a second, so it runs in its own Web Worker
  (`motion-worker.ts` through `checkMotion`), never on the UI thread:
  there it froze the app for most of a second on a phone. Mímir may replace only an
  exercise it created, never with another metric; a built-in is never
  rewritten. Programs may use the built-ins and Mímir's own exercises
  (`usableExercises`), never one logged by hand without an animation.
- **The app writes what it can compute.** `readProgram` reads the model's
  JSON with a strict zod schema (`ProgramInputSchema`: wrong types and
  unknown fields come back to the model with their path), and the model
  writes `plan` in exactly the stored shape. Interval, EMOM and flow
  schemes are computed (`schemeOf`), so the arithmetic on the card is the
  player's, never the model's. Each tool's arguments have a schema too.
- **Storage.** Saved programs are `Template`s in the training data
  (`AppData.programs`, the store's `programs` table, decoded strictly on
  every load). The former built-ins keep their `tpl-` ids; new ones start
  `mimir-`. Mímir's exercises are rows of `exercises` with their guide as
  JSON (`ex-mimir-` ids).
  The chats are there too (`AppData.mimir`, the `mimir_chats`,
  `mimir_items` and `mimir_messages` tables), so they survive a restart and
  their writes fail in the same red banner as a logged set. See
  [`src/lib/programs.ts`](src/lib/programs.ts). Everything that looks a template up by id
  goes through `allTemplates()` / `templateById()` there, so every program
  gets its music, voice lines and session details.
- When you change the template format or a player, update Mímir's system
  prompt in `mimir.ts` in the same change: it is the model's only manual.

### Built-ins are seeded once, never refreshed

`mergeBuiltIns` ([`src/lib/store.ts`](src/lib/store.ts)) pushes only ids it has
never seen, and the write-back only inserts rows the database does not
already hold. New built-in exercises therefore reach existing installs — **but edits to an already-seeded row do not.** Changing a shipped
exercise's name, metric or muscles is a no-op on every device except a fresh
install, and you will not notice, because your dev database is fresh.

What follows from that:

- **Built-in animations and cues are pure code.** They are never persisted;
  they are resolved from `MOTIONS` and `LIB` on every render, and a fix
  reaches every install on the next build. **Programs are not code any
  more:** a change to one is Mímir's, on the phone. Never edit
  `first-programs.json` or its migration once shipped.
- **A semantic correction to an existing built-in exercise ships as a NEW
  exercise id;** the programs that use the old one are Mímir's to repoint.
  Leave the old id alone — it is a foreign key in sessions and personal
  records the owner has already logged. Commit `4a66abe` took exactly this
  path for Murph's squat. Changing a metric (say, Farmer's Carry from
  `weight_reps` to a carry metric) is a semantic correction, not a typo fix.
- **Do not add a blanket "refresh all built-ins on open" pass.** Rows on a
  device can differ from the seed on purpose — `mergeBuiltIns` renames a
  superseded exercise to "(old)" and hides it — and a blanket overwrite
  would silently undo that and anything else written since. That is the
  silently-wrong outcome the philosophy above forbids, traded for a
  convenience.

### Writing animations

Choreography lives in [`src/lib/exercise-motion.ts`](src/lib/exercise-motion.ts).
The stage is 100×100 with contact points at y=88 and a ground line at y=90.
Every pose uses a shared skeleton: 23-unit torso, 12+12-unit arms, and
17+17-unit legs. Elbows and knees are solved **after** sampling the timeline.
Do not go back to hand-morphing independent limb paths: that disconnects
joints and makes limbs shrink in the intermediate frames.

- Author the whole movement, including recovery, landing and reset. Timing
  comes from explicit timeline positions; use arcs for swings and pedals.
- Keep supporting hands, feet and knees planted. Targets must be reachable;
  solver clamping is numerical protection, not an authoring shortcut.
- Keep the same bend branch through a timeline. A branch change while a
  joint is bent produces an instantaneous flip. Interpolate free arms around
  the shoulder when a straight target interpolation would cross the joint.
- Use the lighter far-side limb to preserve depth during crossings. Do not
  pin both legs to opposite sides merely to avoid overlap: that destroys the
  alternating gait. Seated hip rotations use floor-plane foreshortening.
- Distinct movements need distinct definitions: Power Clean is not a hinge,
  Wall Ball is not a barbell thruster, and front/back racks differ.
- `ExerciseAnim` caches solved frames and uses native SVG/SMIL playback.
  Keep the path command structures and equipment counts stable throughout
  each loop. Hide a thrown ball during reset instead of reversing its flight.
- Run `bun run test`, `bun run build` and `bun run check:content`. The animation
  tests cover lengths, contacts, clipping, continuous loops, joint flips,
  native interpolation, equipment release and built-in mappings. Also inspect
  full cycles at 62 px (library) and 170 px (player); geometry checks cannot
  judge whether an exercise is recognizable.


---

## Things that are easy to get wrong

- **Timing.** The interval player is anchored to the wall clock
  ([`src/components/WodPlayer.tsx`](src/components/WodPlayer.tsx)): elapsed
  time comes from `Date.now()` and the current step is derived from it. Do not
  reintroduce an accumulator — Android freezes the WebView in standby, and an
  accumulated timer silently desyncs the whole workout.
- **React purity.** ESLint enforces `react-hooks/purity` and
  `react-hooks/refs`. `Date.now()` and `ref.current` cannot be read during
  render. Put the impure read in an event handler or an effect and pass the
  value in.
- **Music choice.** Every workout plays either its own battle track or
  songs from a set (`music-choice.ts`): its own choice from the picker on
  its page, else the default the owner sets in Skipan → Music (until he
  picks one, each workout's own track). Songs follow the workout's shape
  on a high level only (`workout-music.ts`): an EMOM's warm-up and every
  yoga flow play Low, the rest plays the template's `music.energy`
  (default Peak; mobility Low; a ride without intensities Mid). A long
  stretch is cut into 2-minute blocks so the set's songs rotate rather
  than one 16-bar loop playing for 18 minutes. Those blocks are the same
  `MusicPlan` a ride books, so the same mixer and native player
  (`useWorkoutMusic`) play them. A section boundary inside a workout must
  sit on the 20 s bar grid (check:content checks EMOM warm-ups). Never follow
  each station: a 10 s rest has no room for the 3-2-1 crossfade.
  Cues duck the music, and guided workouts cue every station: they duck
  lightly (`LIGHT_DUCK`, own track and songs alike), rides deep. At the
  ride's depth the music all but stopped at each exercise and swelled
  back, which sounded like the same song starting over. Back-to-back
  blocks on the same song are one booking (`mergeRepeats`), so a song
  never crossfades into itself.
- **The tabs.** Den (the calendar), Hunt (the programs), Mímir, Saga (Log,
  Form, Records and Lore: the training thesis, the document library, the
  music library and the exercise library, each page on the Lore's stack).
  Skipan is not a tab: it is the gear on the right of every screen's header
  (`ScreenHeader` / `SettingsGear`, SKP-1; Dial's ENT-3 and ENT-4 waived).
- **One header.** Every screen's header is `ScreenHeader`: an optional
  `BackButton`, eyebrow and a one-line title (22 px, ellipsis, never
  wrapping), the screen's own 40 px `head-btn` buttons, the gear, and the
  rune band under the whole row. Don't hand-build a header, add a mark
  beside the title, or size a title per screen: the owner reads a
  different header on each tab as a broken app. Pages one level down
  (`PageHead`) are the same header with Back.
- **The calendar.** Workouts planned for local days (`AppData.calendar`,
  the `calendar` table; `lib/calendar.ts`, .spec/calendar.json). Mímir
  plans with `schedule` / `unschedule`, or `save_program` with `day` for a
  one-off: a program made for that day (`SavedProgram.oneOff`) that lives
  on the calendar only, never in the Hunt (`libraryPrograms`), and goes when
  it is taken off unused. The Den shows today with Start, then the
  `DAYS_AHEAD` days after; the owner moves, removes and adds entries there.
  A planned workout is done once a session of its program is finished on
  its day (`isDone`).
- **Weekly goals.** What a week must hold, the days free
  (`AppData.goals`, the `weekly_goals` table; `lib/goals.ts`,
  .spec/goals.json): a text and at most `MAX_TARGETS` counters, each a
  label, a measure, a whole goal and an optional cap. **The app counts,
  never the model:** a measure is one of a closed list
  (`GoalMeasureSchema`: strength = done weight × reps sets, hard =
  minutes at or above a zone, zoneMinutes, workouts), each a pure function
  of what was done (`workoutsOf`, `contribution`), never of a program's
  name or kind. Heart rate is the watch's for a session it overlaps, the
  strap's trace against the Skipan zones only when the watch has none, and
  a watch activity Varg never saw counts on its own; a workout without
  heart rate counts toward no heart-rate counter and is named in red. Every
  change is a new version from a Monday, never before this week's: a week
  is held to the newest version written for it or before it (`goalFor`),
  and `targets: []` ends the goal. Mímir writes it with `set_weekly_goal`
  only when asked or agreed, reads `get_weeks`, and every chat carries this
  week's count (`goalBlock`). A new kind of counter is one `GoalMeasure`
  case (schema, Rust `model.rs`, `measureProblems`, `contribution`,
  `measureLabel`) and Mímir's prompt; never free text the model reads.
- **Music screens.** The music library is a stack of real screens in
  the Saga's Lore (`views/Music.tsx`: sets, a set's songs, new song, own tracks, one
  track), owned by the Library so Back pops one screen. Don't bring back
  sheets for it, and don't move it back into Skipan: settings are one level
  deep (Dial, below). Skipan → Music keeps only the default music and the
  kie.ai key.
- **Skipan is Dial.** The settings follow the shared part Dial
  ([`.spec/dial`](.spec/dial), Varg's choices in
  [`.spec/skipan.json`](.spec/skipan.json)): the gear at the top right of
  every screen (highlighted on Skipan itself, where it closes it), a list of sections one level deep
  (`settings-sections.ts`, general first), each a page with an address.
  Anything that finds something not set up links straight to its section
  with `openSettings(section)` (`lib/nav.ts`), never "go to Skipan". Back
  from Skipan returns to where it was opened. A switch or choice applies at
  once, with no Save; a key is saved explicitly and checked with its
  service, the answer beside it. ENT-1, ENT-3 and ENT-4 are waived: the
  entry is the gear, named Skipan, not a tab.
- **Audio.** The countdown cues and the battle track share one
  `AudioContext`, unlocked from the Start tap (an adaptive ride in the
  Android app plays its music natively instead; see The bike). Music ducks under cues and its
  loop seam is crossfaded, because generated tracks are always shorter than
  the workout. See [`src/lib/track.ts`](src/lib/track.ts).
- **System bars.** The Android WebView ignores `<meta name="theme-color">`,
  so the phone's status and navigation bars are coloured natively
  ([`src-tauri/plugins/varg-system`](src-tauri/plugins/varg-system)):
  `theme.ts` calls `system_bars` with the theme's `--bg` and light or dark
  icons whenever the theme resolves. Without it the generated activity
  theme left a black status bar over the light theme. `gen/android` is
  regenerated on every release, so fix bar colours here, never by
  patching generated theme XML.
- **GPS.** Run tracking lives in native code
  ([`src-tauri/plugins/varg-gps`](src-tauri/plugins/varg-gps)): an Android
  foreground location service, because the WebView is frozen while the phone
  is locked. It records the wall-clock moment the target distance is reached;
  the for-time player turns that into the stage's mark when it next wakes.
  Do not move distance tracking into JavaScript — it would stop at the
  pocket. Every GPS failure is shown on the stage in red; never fall back to
  a quiet "off".
- **The bike.** Power, cadence and kcal come from the bike over Bluetooth
  ([`src-tauri/plugins/varg-bike`](src-tauri/plugins/varg-bike)), which
  only forwards raw FTMS / Cycling Power packets; all byte parsing is in
  [`src/lib/bike.ts`](src/lib/bike.ts), unit-tested. Keep it that way —
  native code is the part nobody can test without the bike. No data is
  shown in red with a manual Done for kcal targets, never a silent stall.
  Rides keep running with another app on screen: a foreground service
  (`RideService`) holds the connection, records every packet, and plays
  the cues on a schedule the player sends (`rideSchedule`). On return the
  player replays the packets one by one through `RideRun`. Cues sound once:
  the service only while Varg is off screen, the app only while on it.
  Whether Varg is on screen comes from Android's own activity callbacks
  (`BikePlugin`): Tauri's plugin onPause/onResume did not arrive reliably
  and the coach went silent off screen. In the Android app the ride's
  music is played natively, not by the WebView, which kept playing off
  screen but stopped switching songs: the app computes the score
  ([`src/lib/score.ts`](src/lib/score.ts): every voice, its start, buffer
  offset, rate, gain and high-pass curves, in wall-clock time; tested) and
  `MusicEngine` renders it with `MusicMixer` into an AudioTrack, its clock
  held to the wall clock by the track's timestamps. A voice's place in
  its song is a pure function of the clock, so a new score replaces the
  old without a seam. Songs go over once per composed track (16-bit PCM of
  the cut lead-up and loop, cached natively). `MusicMixer` is plain
  Kotlin, tested on the JVM (`src/test`, including the app's own score as a
  fixture that `scripts/score.test.ts` keeps current); the browser mixer
  plays the same score in the web build. Service cues duck the music.
- **Garmin.** [`src/lib/garmin.ts`](src/lib/garmin.ts) talks to the Garmin
  Connect Personal API with the owner's key: read-only, no server. FTP is
  not in the profile; it comes from the newest ride's `functionalThresholdPower`.
  Watch activities are matched to Varg sessions by **overlapping time**,
  never start time: the watch and Varg are started by hand, independently
  (`matchSessions`, tested in `scripts/garmin.test.ts`). Everything fetched
  is a re-fetchable cache in the settings store, not the training data. Sync
  failures stay on screen in red (Skipan, the Den's "Last night" card).
  The sync pulls everything the Personal API offers that says something
  about training (.spec/form.json), and all of its history (FRM-8): every
  activity once (`activitiesComplete`), then the recent days; a year of
  days on the first sync, a week overlapped after, and one more year back
  per sync until a year holds nothing (`daysFrom`, `daysComplete`,
  `garmin-days.ts`: daily summaries, HRV with its balanced band, sleep,
  VO2max, weight; range endpoints a month at a time); the zones (followed
  like FTP, `followZones`) and Fitness Age; and the detail of every
  activity, newest first, 40 per sync, and for long efforts with heart
  rate and an output, its original file. The cache only grows: never trim
  it. The history lives under kv keys of its own (activities, days,
  details), written only when it changes; the small state is rewritten on
  every sync step and must stay small. Every request goes through
  `request()`: one at a time, 400 ms apart, a 429 waited out when short
  (Retry-After) and otherwise a persisted `pausedUntil` that every request
  and sync respects (FRM-11). Never fire Garmin requests in parallel: the
  first full-history sync did, and Garmin refused it with 429. A
  `RateLimited` error is never stored as an activity's failure. The file is a ZIP of
  a FIT file, decoded and measured in a Web Worker (`fit.ts`,
  `fit-worker.ts`): only the numbers are kept (decoupling, EF, VI), never
  the series. Each reader is pure and tested (`scripts/form.test.ts`, with
  a FIT and ZIP writer of its own); every part fails on its own, named.
- **Form.** [`src/lib/form.ts`](src/lib/form.ts) turns that record and
  the sessions into the owner's form: readiness against the owner's own
  28-day median, flags (labels with their numbers, thresholds as named
  constants), engine, recovery, load, body. `currentForm` (`form-now.ts`)
  is the one entry: Mímir's `get_form` and the Saga's Form read the same
  numbers. Heart-rate recovery is Varg's own: after a guided, for-time or
  ride workout with the strap, `useHeartRate` keeps reading for 60 s and
  saves the end and +60 s readings on the session (`heartRate.recovery`),
  shown counting down on the finish screen (`RecoveryLine`). The strap's
  service queues every beat with its time, so a locked phone still gets
  the right reading. A metric goes into form.ts, never into a screen or
  into Mímir's prompt as arithmetic.
- **The thesis.** [`src/lib/thesis.ts`](src/lib/thesis.ts),
  .spec/thesis.json (adapted from Tally's manuals, madsbuch/tally): the
  principles the training follows, one Markdown page. Every edit is a new
  row of `thesis_versions` (`AppData.thesis`), never an update; the newest
  is followed. Mímir writes the whole page with `write_thesis` only when the
  owner asked or agreed, and every chat's instructions carry it in full
  (`thesisBlock`): plan by it, say when departing, argue a change with
  numbers. The owner edits it by hand in the Lore (a version of its own,
  `editedBy: "you"`, which Mímir keeps as written).
- **Documents.** [`src/lib/documents.ts`](src/lib/documents.ts),
  .spec/library.json (adapted from Tally's document library): a photo or
  PDF is filed at once (bytes in `blobs`, store "documents"; the row in
  `documents`) and read in the background, once, by the reading model
  (Skipan → Mímir, else Mímir's model) through `askAboutFile`: images as
  `image_url`, PDFs as OpenRouter `file` parts, which OpenRouter parses.
  The answer is read loosely (`readAnswer`) into the strict stored shape:
  values exactly as printed, never interpreted. Reading holds the foreground
  service like an answer (`holdAnswer` is counted, so the two overlap); cut
  short off screen it stays pending and App resumes it on screen. Mímir has
  an index in its instructions (`documentLines`) and `get_document`;
  numeric values are markers over time (`markers`), in the Form's Blood
  section and in `get_progress`. Mímir is a trainer here: never diagnose.
- **Diagnostics.** [`src/lib/diagnostics.ts`](src/lib/diagnostics.ts),
  .spec/diagnostics.json (after madsbuch/learn-polish): what the app noted
  about itself, in Skipan → Diagnostics with the build (`build-info.ts`),
  Copy all, Refresh and Clear. In the app it is a file beside the database
  written by Rust (`varg_store::diagnostics`, the `diagnostics_*` commands),
  so it is written when the database will not open and catches panics; in a
  browser it is memory. Anything that fails or takes time notes it
  (`note`, `noteError`, `noteUnreadable` with the start of the reply):
  every Garmin sync with what it fetched, Mímir's failed answers and tools,
  documents, saves, music and voice, uncaught errors, startup. When you add
  work that can fail in the background, note it there: a red line on
  screen says what; the log says what happened around it. Noting never
  throws. With nine sections Skipan carries Dial's search
  (`searchSections`, each section's `settings` listed in settings-sections.ts).
- **Progress.** [`src/lib/progress.ts`](src/lib/progress.ts) is every
  tracked metric as a dated series over all the history (`METRICS`,
  `seriesOf`), each lift as its best Epley estimate per session
  (`liftSeries`; sets over 12 reps estimate nothing), and the month-by-month
  table Mímir's `get_progress` returns (`progressTable`). Every Form tile
  that tracks something opens its history (`HistorySheet` in
  `views/Form.tsx`, `TrendChart`): 3 M · 1 Y · All, up to 70 values as
  they are, a year by week, longer by month. A new metric is one entry in
  `METRICS` and one case in `seriesOf`; the chart, the sheet and Mímir's
  table follow.
- **Heart rate.** The chest strap is its own plugin
  ([`src-tauri/plugins/varg-hr`](src-tauri/plugins/varg-hr)), built like the
  bike: native code scans, connects, reconnects and queues raw 0x2A37
  packets; parsing and the recording (`HrRecorder`) are in
  [`src/lib/hr.ts`](src/lib/hr.ts), unit-tested. `useHeartRate` in
  [`src/components/HeartRate.tsx`](src/components/HeartRate.tsx) is the
  whole player integration: it connects the paired strap, marks the
  workout active (`setHrWorkout`), and `attach` adds the summary to the
  session being logged. Once connected, the strap stays connected for as
  long as Varg lives: a foreground service (`HrService`) holds it through
  the locked phone, another app on screen and the gaps between workouts.
  Players never disconnect it. The service lets go when Varg is swiped
  away (`onTaskRemoved`), when the strap is forgotten in Skipan, or after
  20 minutes with no workout running. That timer is native because the
  WebView's timers stop in the background. Like the bike,
  the strap is connected *before* the clock starts: with a strap paired,
  a guided workout opens `HrConnectSheet` (live bpm, then start with or
  without it) and a ride's connect sheet carries a `StrapCard`; a
  heart-rate ride cannot start until the strap reads. Every player shows
  the heart rate in the top bar, small, under the workout's name
  (`TopTitle` in [`src/components/TopBar.tsx`](src/components/TopBar.tsx)):
  the live bpm and zone, or — no skin contact, nothing coming in, a
  dropout, a failed service — what is wrong in red, tappable to retry,
  shown only while it is wrong and never a held last number. The top
  bar's buttons sit in fixed slots, voice · music · close: one a workout
  lacks (no voice lines, music not ready) stays as an invisible `Slot`,
  so Stop never moves. Check every player at
  360×640 and at the owner's phone (about 459×948) after touching this. The session stores the summary as JSON in
  `sessions.heart_rate`. Garmin Connect is the owner's source of truth
  for history: a session whose overlapping watch activity has heart rate
  shows the watch's numbers, and the strap's recording only fills in when
  there is none. The live strap reading is for the workout itself.
- **Spoken cues.** Guided workouts name what comes next — the first
  exercise in the lead-in, the next one as each rest or move begins — in a
  calm yoga voice or a firm workout voice. The lines are generated through
  kie.ai and cached; `allVoiceLines()` derives them from the player's own
  steps via `configForTemplate`, so new content is voiced automatically. Do
  not hand-maintain a line list. They are generated on open and again
  whenever the programs or exercises change (App.tsx), so a program or an
  exercise Mímir just saved speaks in the owner's chosen voices at once, not
  in the phone's voice until the next launch (MIM-15); its track is composed
  then too. A pass asked for while one runs runs once more after it.
- **Beat model.** Adaptive music finds beats with Beat This! (JKU Linz,
  MIT), its small checkpoint exported to ONNX
  (`src/assets/beat-this/`) and run by onnxruntime-web, bundled, single
  threaded (the WebView is not cross-origin isolated), in a Web Worker
  (`beat-worker.ts`): on the UI thread it froze the interface. Keep the
  spectrogram and the model there; the app only calls `beatThis()`. The network only
  knows its training input: [`src/lib/melspec.ts`](src/lib/melspec.ts)
  must stay identical to torchaudio's log-mel, and
  `scripts/melspec.test.ts` checks it and the peak picking against the
  Python package value by value (`scripts/fixtures/beat-this-ref.json`).
  It costs seconds per song on a phone, so it runs when a song is
  composed, not at the ride; only the loudest 30 s window is read unless
  nothing there is steady. It needs real music: a bare synthetic click
  track can come back with almost no beats.
- **Storage is Rust's.** One SQLite file (`varg.db`, where the old SQL
  plugin kept it, so updates keep the history), owned by the Diesel store in
  [`src-tauri/store`](src-tauri/store), a plain crate tested with
  `bun run test:store`. Three parts, each behind one TS module:
  the training data (`src/db/rust.ts`: exercises, sessions, records, Mímir's
  programs and chat), settings and small state (`src/lib/kv.ts`: a key/value
  table, loaded whole at boot so reads stay synchronous; `main.tsx` awaits it
  before any module loads), and generated audio (`src/lib/blobs.ts`: raw
  bytes over the bridge, never JSON arrays). Do not add `localStorage` or
  IndexedDB anywhere else; use those three.
- **No untyped JSON, anywhere.** Every shape the app stores or sends is a
  zod schema in [`src/lib/schema.ts`](src/lib/schema.ts), and the data types
  in `src/types.ts` are derived from them: one definition per shape. JSON
  enters the app only through `parseAs` / `parseJsonAs` (ESLint refuses
  `JSON.parse` everywhere else): the Rust store's answers (`db/read.ts`,
  row by row, a bad row named in red), every stored setting (`kvRead` /
  `kvReadEach` with a schema: an unreadable one is named in red and its
  default used), the network (OpenRouter, Garmin, kie.ai: their own
  schemas, non-strict because those services add fields, every field that
  is read typed), the model's programs and tool arguments, test fixtures.
  Stored shapes are strict (`z.strictObject`): an unknown field is an
  error. Settings an older version wrote with more fields use `z.object`.
  The Rust side has the same shapes as serde types
  ([`model.rs`](src-tauri/store/src/model.rs): `Template`, `Plan`,
  `ChatItem`, `ChatMessage`, every enum), `deny_unknown_fields`, no
  coercion; nothing there is a `serde_json::Value` once read. Programs
  stored in an older template shape are converted on load and written back
  ([`legacy.rs`](src-tauri/store/src/legacy.rs)). The app sends exactly the
  Rust types' fields (`exerciseWire`…). ESLint also enforces, for all of
  `src`: no type assertions, no `!`, no coercion (`Number()`, `String()`,
  `!!`, `.map(Number)`); typed numbers go through `parseDecimal` or
  `parseWhole`. `scripts/` is held to the same
  rules (type-checked with `tsconfig.scripts.json`, linted with `src`): a test
  uses `must(x)` (`scripts/must.ts`) where it would have written `x!`. In the
  Kotlin plugins: no `!!`, and system services by class
  (`getSystemService(LocationManager::class.java)`, nullable), never
  `getSystemService(NAME) as T`. The two sides share fixtures
  (`src-tauri/store/tests/fixtures/wire.json`: every built-in as a program,
  every chat kind and role; `enums.json`: every enum's values) that `scripts/store.test.ts`
  writes and the Rust tests decode; after a deliberate change to a stored
  shape, regenerate it with `UPDATE_FIXTURES=1 bun test scripts/store.test.ts`.
- **Migrations.** `diesel migration generate <name> --migration-dir
  src-tauri/store/migrations`, write `up.sql` and `down.sql`, then update
  `src/schema.rs` (`diesel print-schema`, keeping Bool and Double as its
  comment explains) and the column list in `schema_matches_migrations`.
  Never edit a migration that has shipped. The first three are the Drizzle
  migrations, adopted on phones that ran them (`adopt_drizzle`).
- **Metric only.** Kilograms and metres, always. No unit toggle.
- **Long lists scroll in.** A list that grows with the owner's history
  (the Saga's Log, the Lore's exercises, a Mímir chat) draws a page and
  more as its end comes near (`useIncremental`, `components/Incremental.tsx`);
  a chat draws its newest messages and earlier ones on the way up, holding
  what is on screen in place. Exercise thumbnails animate once near the
  screen (`LazyThumb`). Dates go through the shared formatters in
  `lib/dates.ts`, never `toLocaleDateString` in a row: a new formatter per
  call was most of the Log's time. Drawing thousands of rows also made the
  screen after them slow, since React tears them all down. Measure with the
  CPU slowed 4× and a year of history before calling a screen fast.
- **Labels, not prose.** It is a training app, not a reading app. Players
  and pre-workout sheets say what to do in a word or two ("Push", "Ease
  off", "HR lost · reconnecting", "97 bpm"), never sentences. Explanations
  belong in this file and in code comments, not on a screen read mid-set.

## Checks

```bash
# Kotlin (plugins' JVM tests): after `tauri android init`, in src-tauri/gen/android
#   ./gradlew :tauri-plugin-varg-bike:testReleaseUnitTest
bun run build          # tsc (app, then scripts) && eslint src scripts && vite build
bun run check:content  # built-in content guards (template-check.ts and more)
bun run test           # recording semantics, animations, the store contract
bun run test:store     # Rust: migrations, the Drizzle upgrade, every read and write
# src-tauri: cargo clippy --all-targets -- -D warnings; cargo test --lib
#   (the storage commands through Tauri's mock IPC; needs the WebKitGTK dev libs)
bun run dev            # browser at :1420, localStorage backend
```
