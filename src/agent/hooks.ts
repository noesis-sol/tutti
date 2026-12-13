// A worker's in-process hook callbacks (§ 4.2): PreToolUse, PostToolUse, PostToolUseFailure,
// PermissionDenied, SubagentStart, SubagentStop and PreCompact. They tell tutti what the worker is doing and when it compacts. They
// run while the tool call waits, so each returns at once with no decision ({}), records in a fiber
// of the session's FiberSet (callbacks.ts), and never fails: an error inside one, thrown or failed, is logged and swallowed, so
// that a hook never holds up the tool call.
//
// One more PreToolUse callback, matcher Agent, keeps the verifier and the test writer in the
// foreground (§ 4.1): agents the main thread launches run in the background by default, and neither
// an agent definition's `background: false` nor CLAUDE_CODE_FORK_SUBAGENT=0 changes that. For a
// call whose `subagent_type` is either it returns `updatedInput`, the call's input with
// `run_in_background: false`, and {} for any other. It sets no permissionDecision, so canUseTool
// and auto mode decide the call as before. It too returns at once and never fails.
//
// The verifier's Agent call shows a verifier round too (verifierEvent): its PreToolUse the
// round's start, with the commits its prompt names, and its PostToolUse or PostToolUseFailure its
// end. The host keeps each worker's rounds as it folds the activity (AgentHost.ts), so that a
// ticket deferred after three rounds with its last fix unverified gets one more
// (src/run/lastRound.ts).
//
// The test writer's Agent call shows a call of its own (testWriterEvent): its PreToolUse the call's
// start and its PostToolUse or PostToolUseFailure its end, with the outcome its answer starts with.
// It starts no early check and counts as no verifier round.
//
// A Bash call that is testing (WorkerState.ts' classify) shows a test run of the worker's own
// (testRunEvent): its PreToolUse the run's start, with its command, and its PostToolUse,
// PostToolUseFailure or PermissionDenied its end, for its card's bar (src/run/ownCheck.ts).
import type {
  HookCallback,
  HookCallbackMatcher,
  HookEvent,
  HookInput,
  HookJSONOutput,
  PreCompactHookInput,
} from "@anthropic-ai/claude-agent-sdk"
import { Cause, Data, Effect, FiberSet, Predicate } from "effect"
import type { TicketId } from "../services/Beads.ts"
import type { testWriterOutcomes, verdicts } from "../services/events.ts"
import type { SessionFibers } from "./callbacks.ts"
import { classify } from "./WorkerState.ts"

/** The hook events a worker's activity comes from. */
export const activityEvents = [
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionDenied",
  "SubagentStart",
  "SubagentStop",
  "PreCompact",
] as const satisfies ReadonlyArray<HookEvent>

/** The verifier's subagent type: the name the worker prompt gives it (§ 4.11). */
export const verifierAgent = "verifier"

/** The test writer's subagent type: the name the worker prompt gives it. */
export const testWriterAgent = "test-writer"

/** The subagent types whose Agent calls run in the foreground, whatever the call asks (§ 4.1). */
export const foregroundAgents: ReadonlyArray<unknown> = [verifierAgent, testWriterAgent]

/**
 * What the foreground PreToolUse callback returns for `input`: for an Agent call to the verifier or
 * the test writer, its input with `run_in_background: false`; for anything else, or input it can't
 * read, {}.
 */
export const foregroundAgent = (input: HookInput): HookJSONOutput => {
  try {
    if (input.hook_event_name !== "PreToolUse") return {}
    const toolInput = input.tool_input
    if (!Predicate.isObject(toolInput) || !foregroundAgents.includes(toolInput.subagent_type)) {
      return {}
    }
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { ...toolInput, run_in_background: false },
      },
    }
  } catch {
    // Nothing a hook does may fail its tool call.
    return {}
  }
}

/**
 * A verifier round as the worker's hooks show it (§ 4.11): its Agent call `call` began, its prompt
 * naming `commits`, the hashes in it, one of them the commit the worker gave it; or the call ended,
 * done or failed.
 */
export type VerifierEvent = Data.TaggedEnum<{
  Began: { readonly call: string; readonly commits: ReadonlyArray<string> }
  /** `verdict`: what its answer starts with, PASS or FAIL; absent when it starts with neither. */
  Ended: { readonly call: string; readonly verdict?: Verdict }
}>

export const VerifierEvent = Data.taggedEnum<VerifierEvent>()

/** A verifier round's verdict, as the verifier's answer starts (§ 4.11). */
export type Verdict = (typeof verdicts)[number]

// The answer's first words: PASS or FAIL, in bold or a heading's, before a colon, a dash or the
// end of the line.
const verdictStart = /^[\s#*_>`]*(PASS|FAIL)(?![A-Za-z0-9_])/

/**
 * The text of a subagent's answer `response`, as its Agent call's PostToolUse gives it (the SDK's
 * AgentOutput, its text in `content`, or the text itself); "" when it has none.
 */
const answerText = (response: unknown): string =>
  typeof response === "string"
    ? response
    : Predicate.isObject(response) && Array.isArray(response.content)
      ? response.content
          .flatMap((block: unknown) =>
            Predicate.isObject(block) && typeof block.text === "string" ? [block.text] : [],
          )
          .join("\n")
      : ""

/**
 * The verdict the verifier's answer `response` starts with, as its Agent call's PostToolUse gives
 * it; undefined when its text starts with neither PASS nor FAIL, or it has no text.
 */
export const verdictOf = (response: unknown): Verdict | undefined => {
  const found = verdictStart.exec(answerText(response))?.[1]
  return found === "PASS" ? "pass" : found === "FAIL" ? "fail" : undefined
}

/** The words in `text` that may be commit hashes, abbreviated or whole, each once, in order. */
export const hashesIn = (text: string): ReadonlyArray<string> => [
  ...new Set(text.match(/(?<![0-9A-Za-z])[0-9a-f]{7,64}(?![0-9A-Za-z])/g) ?? []),
]

/**
 * The verifier round `input` shows: a PreToolUse of an Agent call to the verifier begins one, its
 * PostToolUse or PostToolUseFailure ends it; undefined for anything else, or input it can't read.
 */
export const verifierEvent = (input: HookInput): VerifierEvent | undefined => {
  try {
    if (
      input.hook_event_name !== "PreToolUse" &&
      input.hook_event_name !== "PostToolUse" &&
      input.hook_event_name !== "PostToolUseFailure"
    ) {
      return undefined
    }
    const toolInput = input.tool_input
    if (input.tool_name !== "Agent" || !Predicate.isObject(toolInput)) return undefined
    if (toolInput.subagent_type !== verifierAgent) return undefined
    const call = input.tool_use_id
    if (input.hook_event_name === "PostToolUseFailure") return VerifierEvent.Ended({ call })
    if (input.hook_event_name === "PostToolUse") {
      const verdict = verdictOf(input.tool_response)
      return VerifierEvent.Ended(verdict === undefined ? { call } : { call, verdict })
    }
    const prompt = typeof toolInput.prompt === "string" ? toolInput.prompt : ""
    return VerifierEvent.Began({ call, commits: hashesIn(prompt) })
  } catch {
    return undefined
  }
}

/**
 * A test writer's call as the worker's hooks show it: its Agent call `call` began, or ended, done
 * or failed.
 */
export type TestWriterEvent = Data.TaggedEnum<{
  Began: { readonly call: string }
  /** `outcome`: what its answer starts with; absent where it starts with none, or it failed. */
  Ended: { readonly call: string; readonly outcome?: TestWriterOutcome }
}>

export const TestWriterEvent = Data.taggedEnum<TestWriterEvent>()

/** How a test writer's call ended, as its answer starts: TESTS, NO TESTS or STANDS. */
export type TestWriterOutcome = (typeof testWriterOutcomes)[number]

// The answer's first words: TESTS, NO TESTS or STANDS, in bold or a heading's, before a colon, a
// dash or the end of the line.
const outcomeStart = /^[\s#*_>`]*(TESTS|NO[ \t]+TESTS|STANDS)(?![A-Za-z0-9_])/

/**
 * The outcome the test writer's answer `response` starts with, as its Agent call's PostToolUse
 * gives it; undefined when its text starts with none of TESTS, NO TESTS and STANDS, or it has none.
 */
export const outcomeOf = (response: unknown): TestWriterOutcome | undefined => {
  const found = outcomeStart.exec(answerText(response))?.[1]
  return found === undefined
    ? undefined
    : found === "TESTS"
      ? "tests"
      : found === "STANDS"
        ? "stands"
        : "no_tests"
}

/**
 * The test writer's call `input` shows: a PreToolUse of an Agent call to the test writer begins
 * one, its PostToolUse or PostToolUseFailure ends it; undefined for anything else, or input it
 * can't read.
 */
export const testWriterEvent = (input: HookInput): TestWriterEvent | undefined => {
  try {
    if (
      input.hook_event_name !== "PreToolUse" &&
      input.hook_event_name !== "PostToolUse" &&
      input.hook_event_name !== "PostToolUseFailure"
    ) {
      return undefined
    }
    const toolInput = input.tool_input
    if (input.tool_name !== "Agent" || !Predicate.isObject(toolInput)) return undefined
    if (toolInput.subagent_type !== testWriterAgent) return undefined
    const call = input.tool_use_id
    if (input.hook_event_name === "PreToolUse") return TestWriterEvent.Began({ call })
    if (input.hook_event_name === "PostToolUseFailure") return TestWriterEvent.Ended({ call })
    const outcome = outcomeOf(input.tool_response)
    return TestWriterEvent.Ended(outcome === undefined ? { call } : { call, outcome })
  } catch {
    return undefined
  }
}

/** A verifier round: its Agent call, the hashes its prompt names, and whether it has ended. */
export interface VerifierRound {
  readonly call: string
  readonly commits: ReadonlyArray<string>
  readonly ended: boolean
}

/**
 * A worker's verifier rounds in this run, across its sessions, oldest first; `lastRound` once tutti
 * has given it one more (src/run/lastRound.ts).
 */
export interface VerifierRounds {
  readonly rounds: ReadonlyArray<VerifierRound>
  readonly lastRound: boolean
}

export const noRounds: VerifierRounds = { rounds: [], lastRound: false }

/** `rounds` with `event` in it: a round begun added, one ended marked so. */
export const roundStep = (rounds: VerifierRounds, event: VerifierEvent): VerifierRounds => {
  if (event._tag === "Began") {
    if (rounds.rounds.some((round) => round.call === event.call)) return rounds
    const round = { call: event.call, commits: event.commits, ended: false }
    return { ...rounds, rounds: [...rounds.rounds, round] }
  }
  return {
    ...rounds,
    rounds: rounds.rounds.map((round) =>
      round.call === event.call ? { ...round, ended: true } : round,
    ),
  }
}

/**
 * A test run of a worker's own as its hooks show it: its Bash call `call`, testing, began with
 * `command`; or a Bash call ended, `passed` where it ended in PostToolUse, as a command that exits
 * 0 does, `ms` the time it ran where the hook says.
 */
export type TestRunEvent = Data.TaggedEnum<{
  Began: { readonly call: string; readonly command: string }
  Ended: { readonly call: string; readonly passed: boolean; readonly ms?: number }
}>

export const TestRunEvent = Data.taggedEnum<TestRunEvent>()

/**
 * The test run `input` shows, `checks` being the project's check commands: a PreToolUse of a Bash
 * call that is testing, in the foreground, begins one; the end of any Bash call ends it, if it was
 * one. undefined for anything else, or input it can't read.
 */
export const testRunEvent = (
  input: HookInput,
  checks: ReadonlyArray<string>,
): TestRunEvent | undefined => {
  try {
    switch (input.hook_event_name) {
      case "PreToolUse": {
        const toolInput = input.tool_input
        if (input.tool_name !== "Bash" || !Predicate.isObject(toolInput)) return undefined
        // A command run in the background ends its call at once: its time is no test run's.
        if (toolInput.run_in_background === true) return undefined
        if (typeof toolInput.command !== "string") return undefined
        if (classify(input.tool_name, toolInput, checks) !== "testing") return undefined
        return TestRunEvent.Began({ call: input.tool_use_id, command: toolInput.command.trim() })
      }
      case "PostToolUse":
      case "PostToolUseFailure":
      case "PermissionDenied": {
        if (input.tool_name !== "Bash") return undefined
        const call = input.tool_use_id
        if (input.hook_event_name !== "PostToolUse")
          return TestRunEvent.Ended({ call, passed: false })
        const ms = input.duration_ms
        return typeof ms === "number" && Number.isFinite(ms) && ms > 0
          ? TestRunEvent.Ended({ call, passed: true, ms })
          : TestRunEvent.Ended({ call, passed: true })
      }
    }
    return undefined
  } catch {
    return undefined
  }
}

/** The foreground PreToolUse callback, on Agent calls only. */
export const foregroundMatcher: HookCallbackMatcher = {
  matcher: "Agent",
  hooks: [async (input) => foregroundAgent(input)],
}

/** The SDK's hooks option. */
export type Hooks = Partial<Record<HookEvent, Array<HookCallbackMatcher>>>

/** What a worker's hook callbacks record. Either may fail; the failure is only logged. */
export interface Recorder {
  /** Every callback's input, for the worker's state (§ 4.2). */
  readonly activity: (input: HookInput) => Effect.Effect<void, unknown>
  /** A PreCompact callback's input: a compaction, for triage and the reviewer. */
  readonly compaction: (input: PreCompactHookInput) => Effect.Effect<void, unknown>
}

/** The warning when recording a hook callback of `ticket`'s worker fails. */
export const hookFailed = (ticket: TicketId, event: string, cause: string): string =>
  `${ticket}'s ${event} hook failed to record: ${cause}`

/**
 * The hook callbacks of `ticket`'s worker, recording to `recorder` in the current context as fibers
 * of the session's `fibers`, with the foreground PreToolUse callback after its activity one. `warn`
 * is told of a failure to record; Effect's logger is by default.
 */
export const activityHooks = (
  ticket: TicketId,
  recorder: Recorder,
  fibers: SessionFibers,
  warn: (message: string) => Effect.Effect<void> = (message) => Effect.logWarning(message),
): Effect.Effect<Hooks> =>
  Effect.map(FiberSet.runtime(fibers)(), (run) => {
    const record = (input: HookInput, recording: () => Effect.Effect<void, unknown>) =>
      Effect.suspend(recording).pipe(
        Effect.catchCause((cause) =>
          warn(hookFailed(ticket, input.hook_event_name, Cause.pretty(cause))),
        ),
        Effect.catchCause(() => Effect.void),
      )
    const callback: HookCallback = async (input) => {
      try {
        run(record(input, () => recorder.activity(input)))
        // A compaction is recorded even when its activity can't be.
        if (input.hook_event_name === "PreCompact") {
          run(record(input, () => recorder.compaction(input)))
        }
      } catch {
        // Nothing a hook does may fail its tool call.
      }
      return {}
    }
    const hooks: Hooks = Object.fromEntries(
      activityEvents.map((event) => [event, [{ hooks: [callback] }]]),
    )
    hooks.PreToolUse?.push(foregroundMatcher)
    return hooks
  })
