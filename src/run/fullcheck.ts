// The full check (§ 5 item 12, § 2): the project's check_full (checks.full.command, such as
// scripts/check-full.sh), every suite, those too slow to run on every merge included. It runs once
// a run has ended by itself (READY_EMPTY, LIMIT_REACHED, DRAINED) having merged a ticket, after the
// closing line and before the end record, on the base's head in a worktree of its own on no branch,
// so the main checkout stays as it is; the worktree is removed afterwards, whatever the check left
// in it. Nothing is installed in a new worktree, so the setup command (checks.setup.command, such
// as bun install) runs there first, within check_full's time limit; a setup that fails is said as
// such and files no ticket: it is not a suite's failure. Nor is a command that couldn't be run (it
// didn't start, or its output couldn't be kept): that is FULL_CHECK_NOT_RUN, and files none.
//
// A failure keeps the whole output in the main checkout's .tutti/run/check-full.log (§ 9.1), and
// its last 40 lines go to the log, the reviewer and the run report, after the reviewer's text; it
// files a P2 bug labelled check-full for the suite it failed in (the last SUITE: line), titled
// `Full check fails: <suite>`, unless one is open for that suite already, which is noted instead:
// each failing suite has one ticket. A check that failed while the machine slept (a SLEPT line,
// from its start to its end) runs once more before it files anything, saying why: tutti's own
// limits don't count a sleep, but a test runner's per-test timers do, and fail tests that are fine
// (tutti-ubbq). A second failure files the ticket as any; one across a sleep again names the
// sleeps in it, as it may not be a real failure. A quit while it runs stops it (its process group
// is killed) and says it was skipped. Each way it can go is a full_check record (§ 10). As the
// setup, then the check, starts, it says so to the dashboard (FullCheckOptions' show), whose
// Current box names it.
import { readSync, writeSync } from "node:fs"
import { join } from "node:path"
import { Clock, Duration, Effect, Result } from "effect"
import type { PlatformError } from "effect/PlatformError"
import { AppConfig } from "../core/AppConfig.ts"
import { dateClock } from "../core/localTime.ts"
import { detail, type Line, Log, line, logFile, Tag, ticketLine } from "../core/log.ts"
import { O } from "../native/libc.ts"
import { formatDuration } from "../project/configFile.ts"
import { Beads, beadsWhy, type Issue, type TicketId } from "../services/Beads.ts"
import {
  type CheckError,
  type CheckPassed,
  Checks,
  checksNow,
  setupLogName,
} from "../services/Checks.ts"
import { EventStream } from "../services/EventStream.ts"
import type { fullCheckOutcomes } from "../services/events.ts"
import { Git, type GitError, gitWhy, type Sha, shortHash } from "../services/Git.ts"
import { type Sleep, Wake } from "../services/Wake.ts"
import { runFolder, Worktrees } from "../services/Worktrees.ts"
import { ellipsis } from "../text/marks.ts"
import { escapeMarkdown, sanitizeLine } from "../text/sanitize.ts"
import { flakyWarnings, howFailed, outputTo, recorded, saidOf } from "./check.ts"
import { fullCheckKey, watchCheck } from "./checking.ts"
import type { TicketPhase } from "./phase.ts"
import { say, warn } from "./say.ts"
import { sleepTimes } from "./slept.ts"

/** Marks the ticket filed for a suite the full check failed in (§ 11). */
export const fullCheckLabel = "check-full"

/** The file in the main checkout's .tutti/run/ that holds the last failing full check's output. */
export const fullCheckLogName = "check-full.log"

/** How the full check's worktree's folder name starts, under the worktrees' folder. */
export const fullCheckFolderPrefix = "check-full-"

/** How many of the last lines of a failed full check's output the log, the reviewer and the report have. */
export const fullCheckEnd = 40

/** Begins the title of a ticket filed for a full check's suite. */
export const fullCheckPrefix = "Full check fails: "

/** The most characters a ticket's title has, as workers are asked to keep them. */
export const titleWidth = 60

/** How the full check went, as its full_check record's detail says. */
export type FullCheckOutcome = (typeof fullCheckOutcomes)[number]

/**
 * What the full check runs now, for the dashboard (§ 7.2): the setup before it, or the check, its
 * command, and when it began, in epoch milliseconds.
 */
export interface FullCheckRun {
  readonly step: "setup" | "check"
  readonly command: string
  readonly began: number
  /**
   * The checks gate's (checksGate.ts), which a spec run's dashboard shows as the full check's, its
   * time counted from the gate's start; the end-of-run full check without it.
   */
  readonly gate?: boolean
}

/** How the full check went, for the report. */
export interface FullChecked {
  readonly outcome: FullCheckOutcome
  /** The base's commit it ran on; undefined when git couldn't say. */
  readonly at: Sha | undefined
  /** How long it ran, in milliseconds. */
  readonly took: number
  /** The suite it failed in; absent when it didn't, or when the setup before it failed. */
  readonly suite?: string
  /** The setup command, when the full check failed in it or it could not be run. */
  readonly setup?: string
  /** Where its whole output is, when it failed. */
  readonly output?: string
  /** The end of its output, its last fullCheckEnd lines, when it failed. */
  readonly end: ReadonlyArray<string>
  /** The ticket filed for the suite, or the one open for it already. */
  readonly ticket?: TicketId
  /** What became of the ticket, for a line: `filed X`, `X is open for it already`. */
  readonly filed?: string
  /** The line that said how it went. */
  readonly text: Line
}

/** Whether the full check failed, in a suite or in the setup before it. */
const didFail = (checked: FullChecked): boolean =>
  checked.outcome === "failed" || checked.outcome === "timed out"

/**
 * What the reviewer is told of the full check: the line that said how it went, and, when it failed,
 * the end of its output.
 */
export const fullCheckEvidence = (checked: FullChecked): string =>
  didFail(checked) && checked.end.length > 0
    ? `${checked.text}\nThe end of its output:\n${checked.end.join("\n")}`
    : checked.text

/** The longest run of backticks in `text`. */
const backticks = (text: string): number =>
  Math.max(0, ...Array.from(text.matchAll(/`+/g), (run) => run[0].length))

/** `text`, sanitised to one line, as a Markdown code span that no backtick in it can close. */
const codeSpan = (text: string): string => {
  const one = sanitizeLine(text)
  const fence = "`".repeat(backticks(one) + 1)
  const pad = one.startsWith("`") || one.endsWith("`") ? " " : ""
  return `${fence}${pad}${one}${pad}${fence}`
}

/** `lines`, each sanitised, as a Markdown code block that no line in it can close. */
const codeBlock = (lines: ReadonlyArray<string>): string => {
  const body = lines.map((each) => sanitizeLine(each))
  const fence = "`".repeat(Math.max(3, ...body.map((each) => backticks(each) + 1)))
  return `${fence}\n${body.join("\n")}\n${fence}`
}

/**
 * What the run report says of a full check that failed, `command`, after the reviewer's text, so it
 * is there whatever the reviewer wrote: how it failed, where its whole output is, and the end of
 * the output in a code block; "" for one that didn't fail. Markdown, the run's words escaped.
 */
export const fullCheckReport = (checked: FullChecked, command: string): string => {
  if (!didFail(checked)) return ""
  const text = (untrusted: string) => escapeMarkdown(sanitizeLine(untrusted))
  const how =
    checked.setup === undefined
      ? `${codeSpan(command)} ${checked.outcome} in the suite ${text(checked.suite ?? command)}`
      : `${codeSpan(command)} did not run: the setup before it, ${codeSpan(checked.setup)}, ${checked.outcome}`
  const filed = checked.filed === undefined ? "" : `; ${text(checked.filed)}`
  const output =
    checked.output === undefined ? "" : ` The whole output is in ${codeSpan(checked.output)}.`
  const end =
    checked.end.length === 0 ? " It printed nothing." : ` Its end:\n\n${codeBlock(checked.end)}`
  return `\n## Full check\n\n${how}${filed}.${output}${end}\n`
}

/**
 * Whether the full check runs after a run: the project has one (`command`), the run ended by itself
 * (`stopped` is false: no stop, no hold), and one of its tickets merged.
 */
export const fullCheckDue = (
  command: string | null,
  stopped: boolean,
  phases: Iterable<TicketPhase>,
): boolean => {
  if (command === null || stopped) return false
  for (const phase of phases) {
    if (phase._tag === "Done" && phase.outcome._tag === "Merged") return true
  }
  return false
}

/**
 * The title of the ticket filed for `suite`: `Full check fails: <suite>`, cut to titleWidth. An open
 * one with it, labelled check-full, is the suite's, or one of the suites its title, cut, begins (see
 * filedForSuite).
 */
export const fullCheckTitle = (suite: string): string => {
  const title = `${fullCheckPrefix}${suite}`
  const chars = Array.from(title)
  return chars.length > titleWidth ? `${chars.slice(0, titleWidth - 1).join("")}${ellipsis}` : title
}

/** What a filed ticket's description and notes say of its suite, which tells a cut title's apart. */
const suiteSaid = (suite: string): string => `in the suite ${suite}, at the end of the run`

/**
 * Whether `issue`, an open ticket, was filed for `suite`: titled fullCheckTitle(suite) and labelled
 * check-full. A title cut to titleWidth stands for every suite it begins, so its description, which
 * names its suite, says which.
 */
export const filedForSuite = (issue: Issue, suite: string): boolean => {
  const title = fullCheckTitle(suite)
  if (issue.title !== title || !issue.labels.includes(fullCheckLabel)) return false
  return title === `${fullCheckPrefix}${suite}` || issue.description.includes(suiteSaid(suite))
}

/** A time a command took, to the second: `2m5s`, `0s`. */
const took = (millis: number): string => {
  const seconds = Math.floor(Math.max(0, millis) / 1000)
  return seconds === 0 ? "0s" : formatDuration(Duration.seconds(seconds))
}

/** Copies what the descriptor `from` reads to the descriptor `to`. */
const copyTo = (from: number, to: number): void => {
  const chunk = Buffer.alloc(64 * 1024)
  for (;;) {
    const read = readSync(from, chunk, 0, chunk.length, null)
    if (read === 0) return
    for (let written = 0; written < read; ) {
      written += writeSync(to, chunk, written, read - written)
    }
  }
}

/** Why git or the file system failed, for a line. */
export const worktreeWhy = (error: GitError | PlatformError): string =>
  error._tag === "GitFailed" || error._tag === "GitTimedOut" ? gitWhy(error) : error.message

/** CLEANUP_FAILED: `whose` worktree at `path` is left, as `error` says. */
export const leftWarning = (
  path: string,
  error: GitError | PlatformError,
  whose = "the full check's",
): Effect.Effect<void, never, Log | EventStream> =>
  Effect.gen(function* () {
    const text = ticketLine(
      Tag.cleanupFailed,
    )`${whose} worktree ${path} is left (${worktreeWhy(error)}); git worktree remove --force ${path} removes it`
    yield* warn(text)
  })

/**
 * Removes the worktrees whose folders start with `prefix` that a killed run left, `whose` they
 * are (the full check's, the checks gate's), as a run starts: a run killed while such a check ran
 * (kill -9, a crash) never removed its worktree, nor what the setup installed in it, and git
 * worktree prune keeps one while its folder is there. Each removed is a detail line; one that can't
 * be, a CLEANUP_FAILED warning, as at the end of a check. It never fails.
 */
export const removeLeftWorktrees = (
  prefix: string,
  whose: string,
): Effect.Effect<void, never, Worktrees | Log | EventStream> =>
  Effect.gen(function* () {
    const worktrees = yield* Worktrees
    const logs = yield* Log
    const left = yield* Effect.result(worktrees.leftDetached(prefix))
    if (Result.isFailure(left)) {
      const text = ticketLine(
        Tag.cleanupFailed,
      )`could not look for ${whose} worktrees a killed run left (${worktreeWhy(left.failure)})`
      yield* warn(text)
      return
    }
    for (const path of left.success) {
      const removed = yield* Effect.result(worktrees.removeDetached(path))
      if (Result.isFailure(removed)) yield* leftWarning(path, removed.failure, whose)
      else yield* logs.write(detail`removed ${whose} worktree ${path}, which a killed run left`)
    }
  })

/** Removes the full check's worktrees a killed run left, as a run starts (removeLeftWorktrees). */
export const removeLeftFullChecks: Effect.Effect<void, never, Worktrees | Log | EventStream> =
  removeLeftWorktrees(fullCheckFolderPrefix, "the full check's")

type Env = AppConfig | Beads | Checks | Git | Worktrees | Log | EventStream

/** The run the full check comes at the end of. */
export interface FullCheckOptions {
  /** The branch the run merged into. */
  readonly base: string
  /** When the run started, for the ticket filed: epoch milliseconds. */
  readonly started: number
  /** The setup command as the run has it now, a merge's settings taken (setup.ts); checks.setup's when absent. */
  readonly setup?: string | null
  /** Says what it runs as each of its steps starts: the setup, when there is one, then the check. */
  readonly show?: (running: FullCheckRun) => Effect.Effect<void>
}

/**
 * Runs the full check on the base's head in a worktree of its own, removed afterwards, the setup
 * first when the project has one, and says how it went in a full_check record and the log. A
 * failure keeps its whole output in the main checkout's .tutti/run/check-full.log and files a P2
 * ticket labelled check-full for its suite, unless one is open for it already; a failed setup files
 * none. Interrupted, it says it was skipped. Call it when fullCheckDue says so. It never fails.
 */
export const fullCheck = (options: FullCheckOptions): Effect.Effect<FullChecked, never, Env> =>
  Effect.gen(function* () {
    const config = yield* AppConfig
    const git = yield* Git
    const worktrees = yield* Worktrees
    const logs = yield* Log
    const wake = yield* Wake
    const { base } = options
    const { full } = yield* checksNow
    const setup = {
      command: options.setup === undefined ? config.settings.checks.setup.command : options.setup,
    }
    const command = full.command ?? ""
    const show = (step: FullCheckRun["step"], what: string) =>
      Effect.flatMap(Clock.currentTimeMillis, (began) =>
        options.show === undefined ? Effect.void : options.show({ step, command: what, began }),
      )
    // Its worktree is made as part of the first step, so that the dashboard says so from the start.
    yield* setup.command === null ? show("check", command) : show("setup", setup.command)

    const head = yield* Effect.result(git.revParse(config.repo, base))
    const made = Result.isSuccess(head)
      ? yield* Effect.result(
          Effect.map(worktrees.addDetached(fullCheckFolderPrefix, head.success), (path) => ({
            path,
            at: head.success,
          })),
        )
      : Result.fail(head.failure)
    if (Result.isFailure(made)) {
      const error = made.failure
      const why = error._tag === "ExcludeUnwritable" ? error.message : worktreeWhy(error)
      const text = ticketLine(
        Tag.fullCheckNotRun,
      )`'${command}' could not run on ${base}: no worktree for it (${why})`
      yield* say({ kind: "full_check", detail: "not run", text })
      const at = Result.isSuccess(head) ? head.success : undefined
      return { outcome: "not run", at, took: 0, end: [], text } satisfies FullChecked
    }
    const { path, at } = made.success
    const began = yield* Clock.currentTimeMillis
    const elapsed = Effect.map(Clock.currentTimeMillis, (now) => now - began)

    const run = Effect.gen(function* () {
      const what =
        setup.command === null ? line`'${command}'` : line`'${setup.command}', then '${command}',`
      yield* logs.write(
        ticketLine(
          Tag.fullCheck,
        )`running ${what} on ${base} at ${shortHash(at)} in ${path} (time limit ${formatDuration(full.timeout)})`,
      )
      const checks = yield* Checks
      if (setup.command !== null) {
        const ran = yield* Effect.scoped(
          Effect.flatMap(outputTo({ worktree: path }, setupLogName, "the full check's"), (to) =>
            recorded(
              "setup",
              undefined,
              checks.setup({ cwd: path, ...to, before: "full", command: setup.command }),
            ),
          ),
        )
        if (Result.isFailure(ran)) {
          return yield* failed(options, at, yield* elapsed, ran.failure, path, setupLogName)
        }
        yield* show("check", command)
      }
      // One run of the check, and the machine's sleeps from its start to its end.
      const runCheck = Effect.gen(function* () {
        const from = yield* Clock.currentTimeMillis
        const ran = yield* Effect.scoped(
          Effect.gen(function* () {
            const to = yield* outputTo({ worktree: path }, fullCheckLogName, "the full check's")
            // Current's box draws its bar from what it says of itself as it goes (§ 7.2).
            const watched = yield* watchCheck(fullCheckKey, "full check", "full")
            return yield* recorded("full", undefined, checks.full({ cwd: path, ...to, ...watched }))
          }),
        )
        return { ran, sleeps: yield* wake.sleepsSince(from) }
      })
      let { ran, sleeps } = yield* runCheck
      const rerun = Result.isFailure(ran) && ran.failure._tag === "CheckFailed" && sleeps.length > 0
      if (rerun) {
        yield* logs.write(
          ticketLine(
            Tag.fullCheck,
          )`'${command}' failed on ${base} at ${shortHash(at)} while the machine slept (${sleepTimes(sleeps)}): its tests' own time limits may count a sleep, so it runs once more`,
        )
        yield* show("check", command)
        ;({ ran, sleeps } = yield* runCheck)
      }
      const ms = yield* elapsed
      if (Result.isFailure(ran)) {
        const slept = rerun && sleeps.length > 0 ? sleeps : []
        return yield* failed(options, at, ms, ran.failure, path, fullCheckLogName, slept)
      }
      const again = rerun ? ", run once more: it failed while the machine slept" : ""
      const text = ticketLine(
        `${Tag.fullCheck} passed`,
      )`'${command}' on ${base} at ${shortHash(at)} (${took(ms)})${again}`
      yield* say({ kind: "full_check", detail: "passed", text })
      if (ran.success._tag === "CheckPassed") yield* flaky(command, ran.success)
      return { outcome: "passed", at, took: ms, end: [], text } satisfies FullChecked
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.flatMap(elapsed, (ms) =>
          say({
            kind: "full_check",
            detail: "skipped",
            text: ticketLine(
              Tag.fullCheckSkipped,
            )`'${command}' was stopped after ${took(ms)}, as asked`,
          }),
        ),
      ),
    )

    return yield* Effect.ensuring(
      run,
      Effect.catch(worktrees.removeDetached(path), (error) => leftWarning(path, error)),
    )
  })

/** FLAKY warnings for a full check that passed with tests that failed and then passed on a rerun. */
const flaky = (command: string, passed: CheckPassed) =>
  Effect.forEach(flakyWarnings(line`the full check '${command}'`, passed), (text) => warn(text), {
    discard: true,
  })

/**
 * Keeps the whole output of the full check that failed, `name` in its worktree's .tutti/run/, in
 * the main checkout's .tutti/run/check-full.log, and says where it is; the log, which has the
 * output's end, when it can't be kept there.
 */
const keepOutput = (worktree: string, name: string) =>
  keepRunOutput(worktree, name, fullCheckLogName, "the full check's")

/**
 * Keeps the whole output `name` in a worktree's .tutti/run/ as `keptAs` in the main checkout's
 * .tutti/run/, and says where it is; the log, which has the output's end, when it can't be kept
 * there, said on a detail line naming `whose` output it is. Both are opened through the symlink
 * guard, so a link or a named pipe the check left in place of its output is refused, not followed
 * or waited on.
 */
export const keepRunOutput = (worktree: string, name: string, keptAs: string, whose: string) =>
  Effect.gen(function* () {
    const config = yield* AppConfig
    const worktrees = yield* Worktrees
    const from = join(worktree, runFolder, name)
    const to = join(config.repo, runFolder, keptAs)
    const kept = yield* Effect.result(
      Effect.scoped(
        Effect.gen(function* () {
          const source = yield* Effect.mapError(
            worktrees.openRunFile(worktree, name, O.RDONLY),
            (error) => new Error(`${from} can't be read: ${error.message}`),
          )
          const target = yield* worktrees.openRunFile(
            config.repo,
            keptAs,
            O.WRONLY | O.CREAT | O.TRUNC,
          )
          yield* Effect.try({
            try: () => copyTo(source, target),
            catch: (error) => (error instanceof Error ? error : new Error(String(error))),
          })
        }),
      ),
    )
    if (Result.isSuccess(kept)) return to
    const logs = yield* Log
    yield* logs.write(detail`${whose} whole output can't be kept in ${to}: ${kept.failure.message}`)
    return join(config.repo, logFile)
  })

/** The log's lines under a failed full check's: the end of its output, indented; none without one. */
const endLines = (end: ReadonlyArray<string>): ReadonlyArray<Line> =>
  end.length === 0 ? [] : [detail`the end of its output:`, ...end.map((each) => detail`  ${each}`)]

/**
 * Says the full check failed with `error`, its whole output `name` in the worktree's .tutti/run/,
 * and files its ticket, naming the machine's sleeps during it when it ran once more for a sleep and
 * failed across one again (`slept`); one that could not be run, or a failed setup, files none.
 */
const failed = (
  options: FullCheckOptions,
  at: Sha,
  ms: number,
  error: CheckError,
  worktree: string,
  name: string,
  slept: ReadonlyArray<Sleep> = [],
): Effect.Effect<FullChecked, never, Env> =>
  Effect.gen(function* () {
    const logs = yield* Log
    const events = yield* EventStream
    const { base } = options
    const command = (yield* checksNow).full.command ?? ""
    const how = howFailed(error)
    if (error._tag === "CheckNotRun") {
      // A command that couldn't start, or whose output couldn't be kept, failed in the machine, not
      // in a suite: no ticket, and check-full.log keeps the last failing check's output.
      const filed = "no ticket filed: it is not a suite's failure"
      const what =
        error.check === "setup"
          ? line`the setup '${error.command}', run before '${command}',`
          : line`'${command}'`
      const text = ticketLine(
        Tag.fullCheckNotRun,
      )`${what} ${how} on ${base} at ${shortHash(at)}; ${filed}`
      yield* say({ kind: "full_check", detail: "not run", text })
      return {
        outcome: "not run",
        at,
        took: ms,
        ...(error.check === "setup" ? { setup: error.command } : {}),
        end: [],
        filed,
        text,
      } satisfies FullChecked
    }
    const outcome: FullCheckOutcome = error._tag === "CheckTimedOut" ? "timed out" : "failed"
    const end = error.lastLines.slice(-fullCheckEnd)
    const output = yield* keepOutput(worktree, name)
    if (error.check === "setup") {
      const filed = "no ticket filed: it is not a suite's failure"
      const text = ticketLine(
        Tag.fullCheckFailed,
      )`the setup '${error.command}', run before '${command}', ${how} on ${base} at ${shortHash(at)}; the whole output is in ${output}; ${filed}`
      yield* logs.writeWith(
        [text, ...endLines(end)],
        events.emit({ kind: "full_check", detail: outcome, output, text }),
      )
      return {
        outcome,
        at,
        took: ms,
        setup: error.command,
        output,
        end,
        filed,
        text,
      } satisfies FullChecked
    }
    const suite = error.suite ?? command
    const filing = yield* file({ ...options, at, suite, how, output, said: saidOf(error), slept })
    const asleep = slept.length === 0 ? "" : `, ${sleptAgain(slept)}`
    const text = ticketLine(
      Tag.fullCheckFailed,
    )`'${command}' ${how} on ${base} at ${shortHash(at)}, in the suite ${suite}${asleep}; the whole output is in ${output}; ${filing.filed}`
    yield* logs.writeWith(
      [text, ...endLines(end)],
      events.emit({
        kind: "full_check",
        detail: outcome,
        suite,
        output,
        ...(filing.ticket === undefined ? {} : { ticket: filing.ticket }),
        text,
      }),
    )
    return { outcome, at, took: ms, suite, output, end, ...filing, text } satisfies FullChecked
  })

/**
 * What a full check run once more for a sleep says of its second failure across a sleep, `slept`:
 * `while the machine slept again (14:02-14:39), so it may not be a real failure`.
 */
const sleptAgain = (slept: ReadonlyArray<Sleep>): string =>
  `while the machine slept again (${sleepTimes(slept)}), so it may not be a real failure`

/**
 * Files a P2 bug labelled check-full for `suite`, which the full check failed in, with the lines of
 * its output that say what failed, unless one is open for that suite already, whose notes then say
 * it failed again; either names the machine's sleeps during it, `slept`, where there were any.
 * The ticket, if any, and what became of it, for a line.
 */
const file = (f: {
  readonly base: string
  readonly started: number
  readonly at: Sha
  readonly suite: string
  readonly how: string
  readonly output: string
  readonly said: ReadonlyArray<string>
  readonly slept: ReadonlyArray<Sleep>
}): Effect.Effect<{ readonly ticket?: TicketId; readonly filed: string }, never, Env> =>
  Effect.gen(function* () {
    const beads = yield* Beads
    const logs = yield* Log
    const command = (yield* checksNow).full.command ?? ""
    const run = dateClock(f.started)
    const where = `on ${f.base} at ${shortHash(f.at)}, ${suiteSaid(f.suite)} of ${run}`
    // A test runner's own time limits count a sleep, as tutti's don't.
    const asleep =
      f.slept.length === 0
        ? ""
        : ` It failed while the machine slept, ran once more, and failed ${sleptAgain(f.slept)}: a test's own time limit counts a sleep.`
    // A second ticket is easier to close than a failure nobody hears of.
    const open = yield* Effect.result(beads.list({ labels: [fullCheckLabel] }))
    if (Result.isFailure(open)) {
      yield* logs.write(
        detail`bd can't list the open full check tickets: ${beadsWhy(open.failure)}`,
      )
    }
    const filed = Result.isSuccess(open)
      ? open.success.find((issue) => filedForSuite(issue, f.suite))
      : undefined
    if (filed !== undefined) {
      const noted = yield* Effect.result(
        beads.update(filed.id, {
          appendNotes: `tutti: the full check '${command}' ${f.how} again ${where}; the whole output is in ${f.output}.${asleep}`,
        }),
      )
      if (Result.isFailure(noted)) {
        yield* logs.write(detail`bd can't add a note to ${filed.id}: ${beadsWhy(noted.failure)}`)
      }
      return { ticket: filed.id, filed: `${filed.id} is open for it already` }
    }
    const description =
      `tutti's full check, '${command}' (checks.full.command in .tutti/settings.json), ${f.how} ` +
      `${where}.${asleep} Its whole output is in ${f.output}, until the next full check fails; the lines ` +
      `that say what failed:\n\n    ${f.said.join("\n    ")}\n\n` +
      `Get the suite passing on ${f.base}, then run '${command}' again.`
    const created = yield* Effect.result(
      beads.create({
        title: fullCheckTitle(f.suite),
        description,
        type: "bug",
        priority: 2,
        labels: [fullCheckLabel],
      }),
    )
    if (Result.isFailure(created)) {
      return { filed: `no ticket filed: bd failed (${beadsWhy(created.failure)})` }
    }
    return { ticket: created.success.id, filed: `filed ${created.success.id}` }
  })
