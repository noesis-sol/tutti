// The event stream's records (§ 10), defined with Effect Schema. Every record has
// `v` (1), `time`, `run` and `kind`. Field names are snake_case, and a field
// without a value is left out. Text from tickets, models and tools is kept as it came: JSON
// encoding escapes what a terminal would act on, and keeps each record on one line.
//
// Readers read the kinds and fields they know and skip the rest: a record decodes with its unknown
// keys dropped, and one of an unknown kind doesn't decode.
import { Result, Schema } from "effect"
import { billings } from "../project/flags.ts"

/** The records' version, `v` in each. */
export const version = 1

// RFC 3339 with fractional seconds, in local time, for `time` and `run`.
const Timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/u),
)

export const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const optional = Schema.optionalKey
// A non-negative amount: -0 left out, as JSON writes it 0.
const Amount = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.makeFilter((n: number) => !Object.is(n, -0) || "-0 is 0"),
)
const Usd = Amount
const Seconds = Amount

/**
 * `ms` milliseconds elapsed as a record's seconds, to a tenth: never below 0, as a wall clock that
 * steps back between two readings gives no time, and never -0, which `Seconds` refuses.
 */
export const tenths = (ms: number): number => Math.max(0, Math.round(ms / 100) / 10) || 0

/**
 * What a model's calls used, in tokens (`tokens`): `input` neither written
 * to the prompt cache nor read from it, `cache_write` written to it, `cache_read` read from it, and
 * `output`, thinking included.
 */
export const Tokens = Schema.Struct({
  input: Count,
  output: Count,
  cache_write: Count,
  cache_read: Count,
})
export type Tokens = typeof Tokens.Type

/** Tokens by model, as in `{"claude-opus-5-5":{"input":1834,…}}`. */
export const TokensByModel = Schema.Record(Schema.String, Tokens)
export type TokensByModel = typeof TokensByModel.Type

/** The phases a ticket's time is counted in, in seconds to a tenth (§ 10). */
export const phaseSeconds = ["working", "waiting", "merging", "resolving", "fixing"] as const

/** How long a ticket spent in each phase it entered. */
export const Phases = Schema.Struct({
  working: optional(Seconds),
  waiting: optional(Seconds),
  merging: optional(Seconds),
  resolving: optional(Seconds),
  fixing: optional(Seconds),
})
export type Phases = typeof Phases.Type

/** A ticket's hand-backs in the run: for conflicts and for a failing check, 0 included. */
export const HandBacks = Schema.Struct({ resolve: Count, fix: Count })

// What the record that ends a ticket's part in the run (closed, deferred, aside) says of it
// (`phases`, `hand_backs`, `carried`, `tokens`), and its workers' cost, as the SDK gives it
// (`cost_usd`). A record about a ticket the run didn't take up has none.
const spentFields = {
  phases: optional(Phases),
  hand_backs: optional(HandBacks),
  /** Carried over from an earlier run: its phases count from when this run took it up. */
  carried: optional(Schema.Literal(true)),
  tokens: optional(TokensByModel),
  /** What its workers' turns cost, as the SDK estimates it; absent when no turn reported one. */
  cost_usd: optional(Usd),
}

// What every record begins with: the version, when it was written, when the run started (the same
// in each of a run's records, and in its lock's `started`) and what it is.
const head = <const Kind extends string>(kind: Kind) => ({
  v: Schema.Literal(version),
  time: Timestamp,
  run: Timestamp,
  kind: Schema.Literal(kind),
})

/** How many ready tickets each reason holds back, as in `{"overlap":3,"merge":1}`. */
export const HeldBy = Schema.Struct({
  overlap: optional(Count),
  parent: optional(Count),
  merge: optional(Count),
  solo: optional(Count),
  /** Back in the queue as the setup failed in their worktrees, until a ticket merges or a probe. */
  setup: optional(Count),
})

/** The solo ticket running, or next. */
export const Solo = Schema.Struct({ ticket: Schema.String, next: optional(Schema.Literal(true)) })

// The queue's counts, on dispatch and queue records. held and held_by are there only while a
// ticket is held back; unclosed is left out only before the run could read it.
const queueFields = {
  queued: Count,
  held: optional(Count),
  held_by: optional(HeldBy),
  unclosed: optional(Count),
  solo: optional(Solo),
  /** The run holds a free slot at --machine-workers (`HOLD: MACHINE`). */
  machine_full: optional(Schema.Literal(true)),
}

// A record about one ticket, with its log line: closed, deferred, asked, answered, waits, triage.
const ticketRecord = <const Kind extends string>(kind: Kind) =>
  Schema.Struct({
    ...head(kind),
    ticket: Schema.String,
    title: Schema.String,
    detail: optional(Schema.String),
    text: Schema.String,
  })

// A record that ends a ticket's part in the run, with what it spent: closed, deferred.
const endingRecord = <const Kind extends string>(kind: Kind) =>
  Schema.Struct({
    ...head(kind),
    ticket: Schema.String,
    title: Schema.String,
    detail: optional(Schema.String),
    ...spentFields,
    text: Schema.String,
  })

// A record that is only its log line: drain, resume, probed, done.
const lineRecord = <const Kind extends string>(kind: Kind) =>
  Schema.Struct({ ...head(kind), text: Schema.String })

/** The run's first record. `terminal` is gone; `billing` and `permission_mode` are tutti's. */
export const Start = Schema.Struct({
  ...head("start"),
  version: Schema.String,
  /** The main checkout. */
  repo: Schema.String,
  /** Where finished tickets land. */
  branch: Schema.String,
  /** The ticket the run is scoped to; absent for the whole of bd ready. */
  scope: optional(Schema.String),
  /** The feature request. */
  feature: optional(Schema.String),
  /** A spec run's spec, its path in the repository; `scope` is its root epic. */
  spec: optional(Schema.String),
  /** The URL a spec run's spec was fetched from, without its query and fragment. tutti's own. */
  spec_source: optional(Schema.String),
  concurrency: Count,
  billing: Schema.Literals(billings),
  /** The permission mode in effect, as the login probe reports it (§ 4.13). */
  permission_mode: Schema.String,
  /**
   * --auto-answer: how long a question waits for you before tutti answers it, in ms, 0 for at once;
   * absent without it. tutti's own.
   */
  auto_answer: optional(Count),
  /** An overnight run (--overnight), cleared by its pre-flight; absent otherwise. tutti's own. */
  overnight: optional(Schema.Literal(true)),
})

/** Progress: the START block, worktrees, how workers settled… */
export const Info = Schema.Struct({
  ...head("info"),
  ticket: optional(Schema.String),
  text: Schema.String,
})

/**
 * How a ticket's worker is given the records of its lessons (src/run/playbook.ts; tutti-5fs7.4,
 * after REM, arXiv 2610.27377): staged, the short rule at its start and the longer record once it
 * shows it is struggling, shown once; plain, both at its start.
 */
export const recallArms = ["staged", "plain"] as const

/**
 * What a ticket was dispatched with of the playbook (src/run/playbook.ts): its version, the lessons
 * its worker's prompt has, and those in its scope held back from it, for the holdout.
 */
export const DispatchPlaybook = Schema.Struct({
  version: Count,
  lessons: Schema.Array(Schema.String),
  held: Schema.Array(Schema.String),
  /**
   * How its lessons' records are recalled (tutti-5fs7.4), where one of those shown has one: staged,
   * the rule now and the record once it struggles; plain, both now.
   */
  recall: optional(Schema.Literals(recallArms)),
})

/** A ticket was picked up: `n` and `limit` as in `[n/limit]`; no `limit` for a run without one. */
export const Dispatch = Schema.Struct({
  ...head("dispatch"),
  ticket: Schema.String,
  title: Schema.String,
  n: Count,
  limit: optional(Count),
  ...queueFields,
  /** How many files its footprint names, where the run read one: its size, for its scorecard. */
  footprint: optional(Count),
  /** The playbook's lessons in its scope (src/run/playbook.ts), where it has any. */
  playbook: optional(DispatchPlaybook),
  text: Schema.String,
})

/** The queue's counts changed: the dashboard's In queue. It has no log line. */
export const Queue = Schema.Struct({ ...head("queue"), ...queueFields })

/** Closed and merged (`detail`: `ffd6ce4 merged into main`), or `no change to merge`. */
export const Closed = endingRecord("closed")
/** Set aside; `detail` says why. */
export const Deferred = endingRecord("deferred")
/**
 * Waits on a question for you; `detail` is the question's ID and title. `auto_answering`: tutti
 * answers it at once by --auto-answer, so it doesn't notify.
 */
export const Asked = Schema.Struct({
  ...ticketRecord("asked").fields,
  auto_answering: optional(Schema.Literal(true)),
})
/** Its question was answered. */
export const Answered = ticketRecord("answered")
/** tutti answered a question ticket by --auto-answer, with its recommended `option`. tutti's own. */
export const AutoAnswered = Schema.Struct({
  ...head("auto_answered"),
  /** The ticket that waits on the question. */
  ticket: Schema.String,
  question: Schema.String,
  /** The question's title. */
  title: Schema.String,
  option: Schema.String,
  text: Schema.String,
})
/** Back in the queue until a blocker merges (`WAITS_FOR_MERGE`); `detail` lists them. */
export const Waits = ticketRecord("waits")
/** The triage organ's verdict: `title` is its summary, `detail` as in `environment · high`. */
export const Triage = ticketRecord("triage")

/** A ticket set aside was put back in the queue by an environment hold. */
export const Reopened = Schema.Struct({
  ...head("reopened"),
  ticket: Schema.String,
  detail: Schema.String,
  text: Schema.String,
})

/** What a sync with Linear (tutti-qatu) did with a ticket or an issue. */
export const linearOutcomes = ["created", "updated", "skipped", "failed"] as const

/**
 * A sync with Linear through bd linear: `push`, one ticket pushed (`ticket`), its issue's key
 * (`issue`) where it has one, what the push did (`outcome`; `skipped`: Linear had it so already),
 * and why one `failed`; `last`, a push that still failed at the run's end, LINEAR_PUSH_FAILED.
 * `pull`, a pull from Linear (§ 5 item 20), at the start (`start`) or during the run: the issues it
 * added as tickets, released (moved to Todo, their deferred tickets opened) and otherwise updated,
 * by their Linear keys, and those bd skipped or failed (`failed`); `why`, with none of them, says
 * why the whole pull failed, LINEAR_PULL_FAILED.
 */
export const Linear = Schema.Struct({
  ...head("linear"),
  sync: Schema.Literals(["pull", "push"]),
  ticket: optional(Schema.String),
  issue: optional(Schema.String),
  outcome: optional(Schema.Literals(linearOutcomes)),
  /** A pull: the one at the run's start, before its first fill. */
  start: optional(Schema.Literal(true)),
  added: optional(Schema.Array(Schema.String)),
  released: optional(Schema.Array(Schema.String)),
  updated: optional(Schema.Array(Schema.String)),
  failed: optional(Schema.Array(Schema.String)),
  why: optional(Schema.String),
  last: optional(Schema.Literal(true)),
  text: Schema.String,
})

/** Something to review while the run goes on: `CHECKS_FAILED`, `MERGE_CONFLICT`, … */
export const Warn = Schema.Struct({
  ...head("warn"),
  ticket: optional(Schema.String),
  /** The ticket is left for review, out of this run; `detail` says why. */
  aside: optional(Schema.Literal(true)),
  detail: optional(Schema.String),
  /** Its work is done but it can't merge until you act, as in `merge conflict in a.go`. */
  blocked: optional(Schema.String),
  /** With `aside`: what the ticket spent. */
  ...spentFields,
  text: Schema.String,
})

/**
 * No new tickets while the running ones finish. The text starts with `HOLD: ` and the word,
 * `USAGE_LIMIT` among them; `lifted` when the hold is lifted.
 */
export const Hold = Schema.Struct({
  ...head("hold"),
  ticket: optional(Schema.String),
  blocked: optional(Schema.String),
  lifted: optional(Schema.Literal(true)),
  text: Schema.String,
})

export const Drain = lineRecord("drain")
export const Resume = lineRecord("resume")
/** The probe found the machine working after an environment hold. */
export const Probed = lineRecord("probed")

/** Another tutti or orchestra run on the machine started (`SHARED_MACHINE: …`), or ended. */
export const SharedMachine = Schema.Struct({
  ...head("shared_machine"),
  /** How many other runs are going, which can be 0. */
  shared: Count,
  text: Schema.String,
})

/** A ready ticket waits for a free slot across the machine (`HOLD: MACHINE: …`), once a hold. */
export const MachineHold = lineRecord("machine_hold")

/**
 * The free disk where the worktrees go fell under the disk hold's floor (`HOLD: DISK: …`), a ready
 * ticket about to start, or the hold lifted (`disk hold lifted: …`).
 */
export const DiskHold = Schema.Struct({
  ...head("disk_hold"),
  /** Whether the hold began (true) or lifted (false). */
  held: Schema.Boolean,
  /** The free disk read, in bytes. */
  free: Count,
  /** The folder it was read in: where the worktrees go, or the nearest one above it there is. */
  where: Schema.String,
  text: Schema.String,
})

/**
 * The workers the run allows under memory pressure fell or rose a step (`HOLD: PRESSURE: workers
 * allowed 4 → 3: memory pressure warn for 60 s`, `workers allowed 3 → 4: …`).
 */
export const PressureCap = Schema.Struct({
  ...head("pressure_cap"),
  from: Count,
  to: Count,
  /** What moved it: `memory pressure warn for 60 s`, `memory pressure normal for 5 min`. */
  why: Schema.String,
  text: Schema.String,
})

/** A figure that moved: from, to. */
const Moved = Schema.Struct({ from: Count, to: Count })

/**
 * A worker's share of the machine for its checks moved (`share: cores 5 → 3, memory 6.0 → 3.5 GB;
 * merge check cores 10 → 6, memory 12.0 → 7.0 GB: workers allowed 2 → 1`), and
 * .tutti/run/share.json with it, the merge check's merge-share.json moving with it (src/run/share.ts):
 * the figures are a worker's, the text says the merge check's too.
 */
export const ShareMoved = Schema.Struct({
  ...head("share"),
  cores: Moved,
  /** In MiB, as TUTTI_MEMORY_MB. */
  memory: Moved,
  /** What moved it: `workers allowed 2 → 1`, `other runs' workers 0 → 2`, `memory budget 9.6 → 6.1 GB`. */
  why: Schema.String,
  text: Schema.String,
})

/**
 * A reading of the machine's load, a minute apart, and at each change of the memory pressure's
 * level or of whether swapping is under way: how often runs meet pressure.
 */
export const LoadReading = Schema.Struct({
  ...head("load"),
  pressure: Schema.Literals(["unknown", "normal", "warn", "critical"]),
  /** Pages swapped in and out a minute, rounded; left out before two readings tell. */
  swapping: optional(Count),
  /** The 1-minute load average; left out when not known. */
  load: optional(Amount),
  cores: optional(Count),
  /** The memory of the workers' processes and tutti's own commands, in bytes. */
  memory: optional(Count),
  /** The workers the run allows now (the pressure cap), and its concurrent. */
  allowed: Count,
  concurrent: Count,
})

/**
 * The machine slept (`SLEPT: …`), from when the run last saw it awake to its wake: the run's time
 * limits don't count the time.
 */
export const Slept = Schema.Struct({
  ...head("slept"),
  from: Timestamp,
  to: Timestamp,
  /** From `from` to `to`, to a tenth. */
  seconds: Seconds,
  text: Schema.String,
})

/**
 * The battery fell to one of the levels the run says (`BATTERY: …`), discharging: once each per
 * discharge. tutti's own.
 */
export const Battery = Schema.Struct({
  ...head("battery"),
  /** The level read, in percent. */
  level: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  /** The level it is at or under: 20 or 10. */
  threshold: Schema.Literals([20, 10]),
  text: Schema.String,
})

/** The word a stop's `detail` takes for the account's usage limit. */
export const StopWord = { usageLimit: "USAGE_LIMIT" } as const

/** The loop stopped and needs you; `detail` is the word its text starts with (`PAUSED`, …). */
export const Stop = Schema.Struct({
  ...head("stop"),
  detail: Schema.String,
  ticket: optional(Schema.String),
  blocked: optional(Schema.String),
  text: Schema.String,
})

/** The loop finished: `READY_EMPTY`, `LIMIT_REACHED` or `DRAINED`, as its text starts. */
export const Done = lineRecord("done")

/** How the full check went. */
export const fullCheckOutcomes = ["passed", "failed", "timed out", "skipped", "not run"] as const

/** The full check after a run that ended by itself and merged a ticket. */
export const FullCheck = Schema.Struct({
  ...head("full_check"),
  detail: Schema.Literals(fullCheckOutcomes),
  /** The suite it failed in; none when the setup before it failed. */
  suite: optional(Schema.String),
  /** Where its whole output is. */
  output: optional(Schema.String),
  /** The ticket filed for the suite, or the one already open for it. */
  ticket: optional(Schema.String),
  text: Schema.String,
})

/** How a spec run's checks gate went (checksGate.ts). */
export const checksGateOutcomes = [
  "passed",
  "empty",
  "failed",
  "timed out",
  "not run",
  "answered",
  "waiting",
  "skipped",
] as const

/** A check the checks gate ran: which, how long, and how it went. */
export const GateRan = Schema.Struct({
  check: Schema.Literals(["setup", "fast", "full"]),
  seconds: Seconds,
  outcome: Schema.Literals(["passed", "failed", "timed out", "not run", "skipped"]),
})

/**
 * A spec run's checks gate, once its environment ticket merged (§ 4.14): what it ran, how long it
 * took and how it went; `changed` where its checks were changed in tutti checks' form. tutti's own.
 */
export const ChecksGate = Schema.Struct({
  ...head("checks_gate"),
  detail: Schema.Literals(checksGateOutcomes),
  /** The environment ticket whose merge it followed. */
  ticket: Schema.String,
  ran: Schema.Array(GateRan),
  seconds: Seconds,
  /** Where the whole output of the check that failed is. */
  output: optional(Schema.String),
  /** The question it filed, or waited on, for the maintainer. */
  question: optional(Schema.String),
  /** The checks were changed, and committed on the base, in tutti checks' form. */
  changed: optional(Schema.Boolean),
  text: Schema.String,
})

/** The run's organ calls, added up: those of unknown cost count in `calls` alone. */
export const OrganTotals = Schema.Struct({ calls: Count, turns: Count, cost_usd: Usd })

/**
 * The run's last record: the exit code, the run's `tokens` by model and its `organs`'
 * totals, each left out when there is none, and `cost_usd`, its workers' turns'.
 */
export const End = Schema.Struct({
  ...head("end"),
  code: Count,
  tokens: optional(TokensByModel),
  cost_usd: optional(Usd),
  organs: optional(OrganTotals),
})

/**
 * Which check a `check` record is of (`suite`); `early` is a ticket's early
 * check, while its worker's verifier runs (src/run/earlyCheck.ts).
 */
export const checkSuites = ["merge", "recheck", "fix", "full", "setup", "early"] as const

/** How a check ended (`result`); `not_run`: it couldn't start. */
export const checkResults = ["passed", "failed", "timed_out", "not_run"] as const

/** A check or a setup tutti ran ended; the log has no line for it. */
export const Check = Schema.Struct({
  ...head("check"),
  suite: Schema.Literals(checkSuites),
  /** Whose check or setup it was; absent for the full check's. */
  ticket: optional(Schema.String),
  command: Schema.String,
  /** From its start to its end, to a tenth. */
  seconds: Seconds,
  result: Schema.Literals(checkResults),
  /**
   * Where its whole output is, when it didn't pass: a ticket's, beside its transcript
   * (.tutti/run/workers/<id>/checks/), where it could be kept there.
   */
  output: optional(Schema.String),
  /** What its output said of its failure: the lines saying what failed, else its last lines. */
  said: optional(Schema.Array(Schema.String)),
  /** It ran ahead of its ticket's turn, as the second ticket of the merge train. */
  train: optional(Schema.Literal(true)),
  /** A setup run for an early check (suite `setup`), in the early check's own checkout. */
  early: optional(Schema.Literal(true)),
})

/**
 * What became of an early check (src/run/earlyCheck.ts): it started, was cancelled, could not be
 * run, passed or failed; and, at its ticket's turn to merge, whether its pass was used (`hit`) or
 * not (`miss`).
 */
export const earlyCheckOutcomes = [
  "started",
  "cancelled",
  "not run",
  "passed",
  "failed",
  "hit",
  "miss",
] as const

/**
 * A ticket's early check, run while its worker's verifier runs on its branch rebased onto the base
 * in a checkout of its own, for its turn to merge with no second check. tutti's own.
 */
export const EarlyCheck = Schema.Struct({
  ...head("early_check"),
  ticket: Schema.String,
  detail: Schema.Literals(earlyCheckOutcomes),
  /** cancelled, not run, miss: why, in the run's words. */
  why: optional(Schema.String),
  /** The base's commit its branch was rebased onto. */
  base: optional(Schema.String),
  /** The rebased branch's tree, which a merge matches with the base. */
  tree: optional(Schema.String),
  /**
   * cancelled, passed, failed: from its start to its end, to a tenth. hit: the early check's own
   * time, the check-seconds its turn saved.
   */
  seconds: optional(Seconds),
  /** hit: how long its turn waited for it to end, to a tenth. */
  waited: optional(Seconds),
  /** failed: where its whole output is. */
  output: optional(Schema.String),
  text: Schema.String,
})

/** A worker's turn ended: its SDK result, with this turn's share of the session's running totals. */
export const Turn = Schema.Struct({
  ...head("turn"),
  ticket: Schema.String,
  session: Schema.String,
  /** The result's subtype: `success`, `error_during_execution`, `error_max_turns`, … */
  subtype: Schema.String,
  is_error: optional(Schema.Literal(true)),
  /** This turn's share of the session's total_cost_usd. */
  cost_usd: Usd,
  /** The model round-trips within the turn: the result's num_turns. */
  turns: Count,
  /** The turn's time, and the part of it spent waiting on the API. */
  duration_ms: Count,
  api_ms: Count,
  /** This turn's share of the session's tokens, by model, subagents' and compactions' included. */
  tokens: optional(TokensByModel),
})

/** How an organ call ended: answered with a price, answered without one, or with no result. */
export const organOutcomes = ["answered", "unpriced", "no_result"] as const

/** An organ call ended (§ 6.1); the log has its `ORGAN` line. */
export const Organ = Schema.Struct({
  ...head("organ"),
  /** `triage`, `reviewer`, `scout`, … (`predictor` in the events of runs before tutti-wxvk). */
  organ: Schema.String,
  /** The ticket it was about, when it was about one. */
  ticket: optional(Schema.String),
  outcome: Schema.Literals(organOutcomes),
  /** Absent when it is unknown: no result, or a provider that reports no price. */
  cost_usd: optional(Usd),
  turns: optional(Count),
  duration_ms: Count,
  session: optional(Schema.String),
})

/**
 * How a ticket's part in the run ended; `queued`: the run ended with it back in the queue, waiting
 * for a merge, a probe or a slot, after the run took it up.
 */
export const ticketOutcomes = [
  "merged",
  "no_change",
  "set_aside",
  "needs_you",
  "stopped",
  "queued",
] as const

/** The phases that end a ticket's part in the run, for now or for good. */
export const endingPhases = ["Done", "Asked", "Deferred", "Review", "Blocked", "Stopped"] as const

/** The phases in the queue, that a ticket the run took up may be left in as the run ends. */
export const queuePhases = ["Waiting", "Queued", "HeldBack"] as const

/**
 * A ticket's part in the run ended, or ended again after it came back: the totals since the run
 * first took it up, so a ticket's last `ticket_end` in a run gives its whole.
 */
export const TicketEnd = Schema.Struct({
  ...head("ticket_end"),
  ticket: Schema.String,
  outcome: Schema.Literals(ticketOutcomes),
  /**
   * The phase it ended in: `Done`, `Deferred`, `Review`, `Asked`, `Blocked` or `Stopped`; or, as
   * the run ended, `Waiting`, `Queued` or `HeldBack`.
   */
  phase: Schema.Literals([...endingPhases, ...queuePhases]),
  /**
   * Why, where its phase says: `CHECKS_FAILED`, the question's ID, `PAUSED`, what a Waiting
   * ticket waits for, …
   */
  why: optional(Schema.String),
  /** From when the run first took it up to now. */
  seconds: Seconds,
  /** The model round-trips of its workers' turns, their results' num_turns summed. */
  turns: Count,
  ...spentFields,
})

/** What became of a verifier round, or what tutti found of a ticket's last fix (§ 4.11). */
export const verifierDetails = ["began", "ended", "unverified"] as const

/** How a verifier round ended, as its answer starts: PASS or FAIL. */
export const verdicts = ["pass", "fail"] as const

/**
 * A worker's verifier round began or ended, as its hooks show the verifier's Agent call; or tutti
 * found the ticket deferred with its last fix unverified (`unverified`, src/run/lastRound.ts) and
 * gave its worker one more round. tutti's own.
 */
export const Verifier = Schema.Struct({
  ...head("verifier"),
  ticket: Schema.String,
  detail: Schema.Literals(verifierDetails),
  /** ended: the verdict its answer starts with; absent when it starts with neither. */
  verdict: optional(Schema.Literals(verdicts)),
  /** unverified: the fix, the branch's head, that no round checked. */
  commit: optional(Schema.String),
})

/** Where a test writer's call is: begun or ended. */
export const testWriterDetails = ["began", "ended"] as const

/** How a test writer's call ended, as its answer starts: TESTS, NO TESTS or STANDS. */
export const testWriterOutcomes = ["tests", "no_tests", "stands"] as const

/**
 * A worker's call to the test writer began or ended, as its hooks show its Agent call. tutti's own.
 */
export const TestWriter = Schema.Struct({
  ...head("test_writer"),
  ticket: Schema.String,
  detail: Schema.Literals(testWriterDetails),
  /** ended: the outcome its answer starts with; absent when it starts with none, or it failed. */
  outcome: optional(Schema.Literals(testWriterOutcomes)),
})

/** A ticket's verifier rounds, as its scorecard counts them. */
export const ScoreVerifier = Schema.Struct({
  /** The rounds begun. */
  rounds: Count,
  /** The rounds that ended PASS, and FAIL. */
  passed: Count,
  failed: Count,
  /** The verdict of the last round that ended with one. */
  last: optional(Schema.Literals(verdicts)),
  /**
   * With a round: false when tutti found its last fix unverified (`unverified`) and no round began
   * after; true otherwise.
   */
  last_fix_verified: optional(Schema.Boolean),
})

/** The median of the tickets of a size like a ticket's, ended in the run before it. */
export const ScoreMedian = Schema.Struct({
  /** How many tickets it is the median of, the latest score of each. */
  tickets: Count,
  working: Seconds,
  /** Of those that said what they cost. */
  cost_usd: optional(Usd),
})

/**
 * The rubric the auditor reads an ended ticket's transcript against (src/organs/auditor.ts), each
 * item a behaviour to avoid, so a yes is a flag.
 */
export const auditItems = [
  "verifier_before_checks",
  "background_left_running",
  "outside_footprint",
  "asked_what_ticket_said",
  "repeated_failing_command",
  "wrote_main_checkout",
  "code_before_tests",
  "edited_criteria_tests",
  "expectation_fitted",
] as const

export type AuditItemName = (typeof auditItems)[number]

/** An audit item's answer. */
export const auditAnswers = ["yes", "no", "unclear"] as const

/** A scorecard's audit: the items its latest audit flagged, and those it left unclear. */
export const ScoreAudit = Schema.Struct({
  flagged: Schema.Array(Schema.Literals(auditItems)),
  unclear: Schema.Array(Schema.Literals(auditItems)),
})

/**
 * A ticket's scorecard (src/services/scorecard.ts), written after each of its `ticket_end` records,
 * computed from the run's records about it so far: its last `score` in a run gives its whole, as
 * its last `ticket_end` does. tutti's own.
 */
export const Score = Schema.Struct({
  ...head("score"),
  ticket: Schema.String,
  outcome: Schema.Literals(ticketOutcomes),
  phase: Schema.Literals([...endingPhases, ...queuePhases]),
  why: optional(Schema.String),
  verifier: ScoreVerifier,
  hand_backs: HandBacks,
  /** Its time in Resolving and in Fixing, and Working. */
  resolving: Seconds,
  fixing: Seconds,
  working: Seconds,
  /** From when the run first took it up, as its ticket_end's. */
  seconds: Seconds,
  /** Its merge, recheck and fix checks that failed, and that timed out. */
  checks: Schema.Struct({ failed: Count, timed_out: Count }),
  /** The FLAKY warnings of its checks. */
  flaky: Count,
  /** Its tool calls denied: by Claude Code without asking, and by you or tutti when asked. */
  denied: Count,
  /** The questions it asked: question tickets it waited on, and AskUserQuestion's. */
  asked: Count,
  cost_usd: optional(Usd),
  /** How many files its footprint named, as its dispatch said; absent when it didn't say. */
  size: optional(Count),
  /** The median of the tickets of its size class ended before it; absent when there were none. */
  median: optional(ScoreMedian),
  /** The follow-ups and reverts its score_update records have named so far. */
  follow_ups: optional(Schema.Array(Schema.String)),
  reverts: optional(Schema.Array(Schema.String)),
  /** Its latest `audit` so far: the rubric's items it was flagged on, and those left unclear. */
  audit: optional(ScoreAudit),
})

/**
 * Something came of a ticket after it ended, for its scorecard (src/services/scorecard.ts): a ticket
 * filed against it was taken up (`follow_up`), or a commit merged reverted it (`revert`). tutti's
 * own.
 */
export const ScoreUpdate = Schema.Struct({
  ...head("score_update"),
  /** The ticket scored, which may be an earlier run's. */
  ticket: Schema.String,
  /** The ticket filed against it, discovered from it or blocked by it. */
  follow_up: optional(Schema.String),
  /** The commit that reverts it. */
  revert: optional(Schema.String),
  /** revert: the ticket whose merge brought the commit. */
  by: optional(Schema.String),
})

/** One item of an audit, as tutti read the auditor's answer. */
export const AuditItem = Schema.Struct({
  item: Schema.Literals(auditItems),
  answer: Schema.Literals(auditAnswers),
  /** The line of the transcript the auditor quoted, or its words; one line, cut. */
  evidence: Schema.String,
  /** The auditor said yes, and the transcript it was given doesn't hold its quote: read unclear. */
  ungrounded: optional(Schema.Literal(true)),
})

/**
 * The auditor read an ended ticket's worker transcript against its rubric (src/run/auditor.ts),
 * each item yes, no or unclear with its evidence; the ticket's scorecard takes its flags. tutti's
 * own; `text` is its log line.
 */
export const Audit = Schema.Struct({
  ...head("audit"),
  ticket: Schema.String,
  /** How the ticket's part in the run ended, as the ticket_end it follows says. */
  outcome: Schema.Literals(ticketOutcomes),
  items: Schema.Array(AuditItem),
  text: Schema.String,
})

/** What a lesson of the playbook is (src/run/playbook.ts). */
export const lessonKinds = ["strategy", "pitfall", "recovery"] as const

/** Why a lesson was retired: no effect after its uses, a measured harm, you, by a command. */
export const lessonRetired = ["no_effect", "harmful", "by_you"] as const

/** Where a lesson came from: a ticket, and a record of the run about it (`check@<time>`). */
export const LessonEvidence = Schema.Struct({ ticket: Schema.String, event: Schema.String })

/** Why the gate refused a lesson (src/run/playbook.ts). */
export const lessonRefusals = [
  "empty",
  "too_long",
  "bad_scope",
  "weakens_checks",
  "git_or_bd",
  "quotes_transcript",
  "no_evidence",
  "duplicate",
  "capped",
  /** Read from pairs, it cites tickets of fewer pairs than a lesson must recur across. */
  "one_pair",
] as const

/** What called for a reflection: every so many ended tickets, or a cluster of failures. */
export const reflectionTriggers = ["every", "failures"] as const

/**
 * A pair the reflector read by contrast (tutti-5fs7.4): a ticket that didn't go clean and one that
 * did, in the same area, the folders and files their footprints share.
 */
export const ReflectedPair = Schema.Struct({
  bad: Schema.String,
  good: Schema.String,
  area: Schema.Array(Schema.String),
})

/** One lesson the reflector proposed, and what the gate made of it. */
export const ReflectedLesson = Schema.Struct({
  text: Schema.String,
  kind: Schema.Literals(lessonKinds),
  scope: Schema.Array(Schema.String),
  evidence: Schema.Array(LessonEvidence),
  /** Its longer record, where it proposed one that the gate let through. */
  record: optional(Schema.String),
  /** Why the gate dropped the record it proposed, the lesson kept. */
  record_refused: optional(Schema.Literals(lessonRefusals)),
  /** Read from pairs: how many of them its evidence cites a ticket of. */
  pairs: optional(Count),
  /** Admitted: its ID, and whether it went active or waits for you. */
  id: optional(Schema.String),
  state: optional(Schema.Literals(["proposed", "active"])),
  /** Refused: why. */
  refused: optional(Schema.Literals(lessonRefusals)),
  /** The lesson it displaced from a full pool. */
  displaced: optional(Schema.String),
})

/**
 * The reflector read the run's scorecards and transcripts and proposed lessons for the playbook
 * (src/run/playbookRun.ts), each gated. tutti's own; `text` is its log line.
 */
export const Reflection = Schema.Struct({
  ...head("reflection"),
  trigger: Schema.Literals(reflectionTriggers),
  /** The ended tickets it was called for. */
  tickets: Schema.Array(Schema.String),
  /** The pairs it read by contrast, where it had two or more; else it read the worst and the best. */
  pairs: optional(Schema.Array(ReflectedPair)),
  /** The playbook's version after it. */
  version: Count,
  lessons: Schema.Array(ReflectedLesson),
  text: Schema.String,
})

// A difference of two rates: any sign, and never -0, which a line of JSON can't keep.
const RateDifference = Schema.Finite.check(
  Schema.makeFilter((n: number) => !Object.is(n, -0) || "-0 is 0"),
)

/** One lesson's holdout after a ticket, with its counts so far. */
export const MeasuredLesson = Schema.Struct({
  id: Schema.String,
  /** The ticket's worker had it; false: it was held back. */
  shown: Schema.Boolean,
  helpful: Count,
  harmful: Count,
  held_clean: Count,
  held_bad: Count,
  /** Clean rate shown less clean rate held back, -1 to 1, where both have a ticket. */
  effect: optional(RateDifference),
  /** Fisher's exact test of that difference, where both have a ticket. */
  p: optional(Amount),
  retired: optional(Schema.Literals(lessonRetired)),
  /** Its record's recall, for a ticket shown a lesson with a record (tutti-5fs7.4). */
  recall: optional(
    Schema.Struct({
      /** The arm the ticket was in. */
      arm: Schema.Literals(recallArms),
      staged_clean: Count,
      staged_bad: Count,
      plain_clean: Count,
      plain_bad: Count,
      /** Clean rate staged less clean rate plain, where both arms have a ticket. */
      effect: optional(RateDifference),
      p: optional(Amount),
    }),
  ),
})

/**
 * A ticket with lessons in its scope ended, and its scorecard was counted for each
 * (src/run/playbookRun.ts). tutti's own; `text` is its log line.
 */
export const LessonMeasure = Schema.Struct({
  ...head("lesson_measure"),
  ticket: Schema.String,
  /** Its scorecard: merged or closed with no hand-back, failed check or failed verifier round. */
  clean: Schema.Boolean,
  /** The playbook's version after it. */
  version: Count,
  lessons: Schema.Array(MeasuredLesson),
  text: Schema.String,
})

/** What showed a worker was struggling, for its lessons' records (tutti-5fs7.4). */
export const recordWhys = ["verifier", "hand_back"] as const

/**
 * A worker in the staged arm showed it was struggling, and was given its lessons' records once
 * (src/run/playbookRun.ts): its second verifier round began, or a failed check was handed back to
 * it. tutti's own; `text` is its log line.
 */
export const LessonRecord = Schema.Struct({
  ...head("lesson_record"),
  ticket: Schema.String,
  why: Schema.Literals(recordWhys),
  /** The lessons whose records it was given. */
  ids: Schema.Array(Schema.String),
  text: Schema.String,
})

/** What called for a review: the run's every Nth merge, or a scorecard in its worst decile. */
export const reviewTriggers = ["every", "worst"] as const

/** Why a finding wasn't filed. */
export const findingDropped = ["doubtful", "ungrounded", "duplicate", "capped", "failed"] as const

/** One finding of a review, and what became of it. */
export const ReviewFinding = Schema.Struct({
  title: Schema.String,
  severity: Schema.Literals(["severe", "high", "medium", "low"]),
  criterion: Schema.String,
  /** path:line. */
  evidence: Schema.String,
  confidence: Schema.Literals(["high", "medium", "low"]),
  /** The ticket filed for it, or the question asked for a severe one. */
  filed: optional(Schema.String),
  /**
   * Why it wasn't filed: low confidence, a place the merged tree hasn't, alike an open ticket, past
   * the cap, bd failing.
   */
  dropped: optional(Schema.Literals(findingDropped)),
  /** duplicate: the open ticket it is alike. */
  duplicate_of: optional(Schema.String),
})

/**
 * The critic reviewed a merged ticket's work (src/run/critic.ts): its findings, each filed as a
 * follow-up ticket, asked of the maintainer as a question when severe, or dropped and why. tutti's
 * own; `text` is its log line.
 */
export const Review = Schema.Struct({
  ...head("review"),
  ticket: Schema.String,
  trigger: Schema.Literals(reviewTriggers),
  /** The commit the merge put the base at. */
  commit: Schema.String,
  /** The checklist the critic built. */
  checklist: Schema.Array(Schema.String),
  findings: Schema.Array(ReviewFinding),
  text: Schema.String,
})

/** The phases of § 5.1, by their tags. */
export const phaseNames = [
  "Queued",
  "HeldBack",
  "Working",
  "ToMerge",
  "Merging",
  "Resolving",
  "Fixing",
  "Done",
  "Asked",
  "Waiting",
  "Deferred",
  "Review",
  "Blocked",
  "Stopped",
] as const

/** The steps of a merge under way. */
export const mergeSteps = ["rebase", "setup", "check", "fast-forward"] as const

/** A ticket moved from one phase to another (§ 5.1), with the new phase's details. */
export const Phase = Schema.Struct({
  ...head("phase"),
  ticket: Schema.String,
  /** Absent as the ticket enters the machine, ready in bd. */
  from: optional(Schema.Literals(phaseNames)),
  /** Absent as the ticket leaves the machine, no longer in bd ready. */
  to: optional(Schema.Literals(phaseNames)),
  cause: Schema.String,
  /** ToMerge: its place in the merge queue, 1 for next. */
  place: optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  /** Merging: the step under way. */
  step: optional(Schema.Literals(mergeSteps)),
  /** Resolving, Fixing: which hand-back this is. */
  attempt: optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  /** HeldBack, Deferred, Review, Blocked, Stopped: why. */
  why: optional(Schema.String),
  text: optional(Schema.String),
})

export const attentionTypes = ["permission", "question", "elicitation"] as const

/** A question of AskUserQuestion's, as the worker asked it. */
export const AttentionQuestion = Schema.Struct({
  question: Schema.String,
  header: optional(Schema.String),
  options: Schema.Array(
    Schema.Struct({ label: Schema.String, description: optional(Schema.String) }),
  ),
  multi_select: optional(Schema.Boolean),
})

/** A worker waits on you (§ 4.5). */
export const Attention = Schema.Struct({
  ...head("attention"),
  ticket: Schema.String,
  /** The request's ID, as `tutti answer` takes it. */
  request: Schema.String,
  type: Schema.Literals(attentionTypes),
  /** A permission: the tool, and a one-line summary of its input; an elicitation: the server. */
  tool: optional(Schema.String),
  summary: optional(Schema.String),
  /** A question: what it asks. */
  questions: optional(Schema.Array(AttentionQuestion)),
  default_to_no: Schema.Boolean,
  /** A question tutti answers at once by --auto-answer, which doesn't notify. */
  auto_answering: optional(Schema.Literal(true)),
  text: optional(Schema.String),
})

export const permissionAnswers = ["allow", "deny", "allow_run"] as const
/**
 * Who answered: `auto_answer` is tutti, by --auto-answer; `overnight` is tutti denying a request
 * as an overnight run sets its ticket aside.
 */
export const answeredVia = ["screen", "answer_command", "auto_answer", "overnight"] as const

/** A request was answered, or withdrawn by the SDK (`cancelled`, with no answer). */
export const AttentionAnswered = Schema.Struct({
  ...head("attention_answered"),
  ticket: Schema.String,
  request: Schema.String,
  /** A permission's answer, or the labels chosen for a question, in the questions' order. */
  answer: optional(Schema.Union([Schema.Literals(permissionAnswers), Schema.Array(Schema.String)])),
  via: optional(Schema.Literals(answeredVia)),
  /** How long the request was open. */
  after_ms: Count,
  cancelled: optional(Schema.Literal(true)),
  text: optional(Schema.String),
})

/** The classifier, the safety check, a rule or the mode denied a tool call. */
export const Denied = Schema.Struct({
  ...head("denied"),
  ticket: Schema.String,
  tool: Schema.String,
  /** The SDK's `decision_reason_type`: `classifier`, `safetyCheck`, `mode`, `rule`, or another. */
  reason_type: Schema.String,
  reason: Schema.String,
  /**
   * What was denied, when the worker's messages gave the call's input: one line, as Attention's
   * summarize makes it, a Bash call's command, an Edit's or Write's path.
   */
  summary: optional(Schema.String),
  text: optional(Schema.String),
})

export const usageLimitStatuses = ["warning", "rejected", "lifted"] as const

/** The usage limit's status changed (§ 4.12). */
export const UsageLimit = Schema.Struct({
  ...head("usage_limit"),
  status: Schema.Literals(usageLimitStatuses),
  /** The SDK's `rateLimitType`: `five_hour`, `seven_day`, … */
  limit: Schema.String,
  /** When it resets, RFC 3339; absent when the SDK doesn't say. */
  resets_at: optional(Timestamp),
  /** How much of it is used, 0 to 1. */
  utilization: optional(Schema.Finite),
  text: optional(Schema.String),
})

/**
 * A figure of one of the account's usage windows (§ 4.12): the first the run hears, then each that
 * differs, from the `unifiedWindows` of the workers' rate_limit_events.
 */
export const UsageWindow = Schema.Struct({
  ...head("usage_window"),
  /** The window's name as the SDK gives it: `five_hour`, `seven_day`, … */
  window: Schema.String,
  /** How much of it is used, 0 to 1. */
  utilization: Schema.Finite,
  /** When it resets, RFC 3339; absent when the SDK doesn't say. */
  resets_at: optional(Timestamp),
})

/** You sent a worker a message. Its text is recorded nowhere. */
export const Message = Schema.Struct({
  ...head("message"),
  ticket: Schema.String,
  length: Count,
  text: optional(Schema.String),
})

const workerRecord = <const Kind extends string>(kind: Kind) =>
  Schema.Struct({ ...head(kind), ticket: Schema.String, text: optional(Schema.String) })

/** You took a worker over (§ 4.3). */
export const Steered = workerRecord("steered")
/** You handed it back. */
export const Released = workerRecord("released")

/** A worker's session was suspended as the run ended: `why` as state.json has it. */
export const Suspended = Schema.Struct({
  ...head("suspended"),
  ticket: Schema.String,
  session: Schema.String,
  /** `quit`, `PAUSED`, `TICKET_LIMIT`, `waiting on you`, … */
  why: Schema.String,
  text: optional(Schema.String),
})

export const resumedWhy = ["suspended", "answered", "gone", "hand_back", "set_aside"] as const

/** A worker's session was resumed (the log's `RESUMED`). */
export const Resumed = Schema.Struct({
  ...head("resumed"),
  ticket: Schema.String,
  session: Schema.String,
  why: Schema.Literals(resumedWhy),
  text: optional(Schema.String),
})

/** Every kind's schema, by kind. */
export const kinds = {
  start: Start,
  info: Info,
  dispatch: Dispatch,
  queue: Queue,
  closed: Closed,
  deferred: Deferred,
  asked: Asked,
  answered: Answered,
  auto_answered: AutoAnswered,
  waits: Waits,
  reopened: Reopened,
  linear: Linear,
  triage: Triage,
  warn: Warn,
  hold: Hold,
  drain: Drain,
  resume: Resume,
  probed: Probed,
  shared_machine: SharedMachine,
  machine_hold: MachineHold,
  pressure_cap: PressureCap,
  disk_hold: DiskHold,
  share: ShareMoved,
  load: LoadReading,
  slept: Slept,
  battery: Battery,
  stop: Stop,
  done: Done,
  full_check: FullCheck,
  checks_gate: ChecksGate,
  check: Check,
  early_check: EarlyCheck,
  turn: Turn,
  organ: Organ,
  ticket_end: TicketEnd,
  verifier: Verifier,
  test_writer: TestWriter,
  score: Score,
  score_update: ScoreUpdate,
  review: Review,
  audit: Audit,
  reflection: Reflection,
  lesson_measure: LessonMeasure,
  lesson_record: LessonRecord,
  end: End,
  phase: Phase,
  attention: Attention,
  attention_answered: AttentionAnswered,
  denied: Denied,
  usage_limit: UsageLimit,
  usage_window: UsageWindow,
  message: Message,
  steered: Steered,
  released: Released,
  suspended: Suspended,
  resumed: Resumed,
} as const

export type Kind = keyof typeof kinds

/** A record of the event stream, of any kind. */
export const EventRecord = Schema.Union(Object.values(kinds)).annotate({
  title: "tutti event record",
  description: "one line of .tutti/run/events.jsonl",
})
export type EventRecord = typeof EventRecord.Type

/** A record without its head, as the run gives it to the EventStream, which stamps the rest. */
export type Event = EventRecord extends infer R
  ? R extends EventRecord
    ? Omit<R, "v" | "time" | "run">
    : never
  : never

/** A record as one line of events.jsonl, the newline after it left out. */
export const EventLine = Schema.fromJsonString(EventRecord)

const encodeJson = Schema.encodeResult(EventLine)

// What JSON leaves as it is but a terminal showing the file (tail -f) may act on, or show in
// another order: DEL, the C1 controls, the line and paragraph separators, the bidi overrides and
// isolates. JSON.stringify escapes the C0 controls already. Each is escaped as \uXXXX, which
// decodes to the same text.
const unsafe = /[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g

const escapeUnsafe = (c: string): string => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`

/** A line of JSON with those characters escaped: the same JSON, safe to show in a terminal. */
export const terminalSafe = (json: string): string => json.replace(unsafe, escapeUnsafe)

/** `record` as its line in events.jsonl, without the newline; fails on a record that doesn't fit. */
export const encodeLine = (record: EventRecord): Result.Result<string, Schema.SchemaError> =>
  Result.map(encodeJson(record), terminalSafe)

/** A line of events.jsonl as a record; fails on an unknown kind or a field that doesn't fit. */
export const decodeLine = Schema.decodeUnknownResult(EventLine)
