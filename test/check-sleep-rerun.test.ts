// A merge check, an early check and --overnight's pre-flight check on the base that failed while
// the machine slept (tutti-o9qb, after tutti-ubbq's full check): a test runner's own time limits
// count a sleep, as tutti's don't, so such a check runs once more, at once, before anything comes
// of its failure; at most once. A failure with no sleep during it, a time-out and a check not run
// are not run again. Each runs on the test layers with a Wake whose sleeps the scripted check notes
// as it runs: under the scenario harness's TestClock, moved over the sleep; on the live clock in the
// pre-flight, its sleep noted as it ends.
import { describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BunServices } from "@effect/platform-bun"
import { Clock, Context, Duration, Effect, Exit, Layer, Option, SubscriptionRef } from "effect"
import { TestClock } from "effect/testing"
import { noServersNote } from "../src/agent/mcp.ts"
import { preflightLayers } from "../src/cli/start/layers.ts"
import type { AppConfigValue } from "../src/core/AppConfig.ts"
import { updateTemplates } from "../src/init/update.ts"
import { makePrinter } from "../src/print/organLine.ts"
import { tuttiScheme } from "../src/project/scheme.ts"
import { make as makeEarly } from "../src/run/earlyCheck.ts"
import { Ledger, type State } from "../src/run/ledger.ts"
import { unknownKernel } from "../src/run/load.ts"
import { type MergeQueue, make as makeQueue } from "../src/run/mergequeue.ts"
import type { FinishedTicket } from "../src/run/mergeShared.ts"
import { type Night, preflight } from "../src/run/overnight.ts"
import { Move, type TicketPhase } from "../src/run/phase.ts"
import { gb } from "../src/run/processes.ts"
import { sleepTimes } from "../src/run/slept.ts"
import type { Started } from "../src/run/startup.ts"
import { Beads, type TicketId } from "../src/services/Beads.ts"
import {
  type CheckError,
  CheckFailed,
  CheckNotRun,
  type CheckResult,
  CheckTimedOut,
} from "../src/services/Checks.ts"
import type { EventRecord } from "../src/services/events.ts"
import { Git } from "../src/services/Git.ts"
import { Store } from "../src/services/Store.ts"
import { type Sleep, Wake, wakeOf } from "../src/services/Wake.ts"
import { Worktrees } from "../src/services/Worktrees.ts"
import * as TestAccount from "../src/testing/Account.ts"
import * as TestAppConfig from "../src/testing/AppConfig.ts"
import * as TestBeads from "../src/testing/Beads.ts"
import * as TestChecks from "../src/testing/Checks.ts"
import { type CheckRun, passed, type Scripted } from "../src/testing/Checks.ts"
import { Captured } from "../src/testing/EventStream.ts"
import * as TestGit from "../src/testing/Git.ts"
import { type Files, Repository } from "../src/testing/Git.ts"
import { layer as logLayer, texts } from "../src/testing/Log.ts"
import { layer as probeLayer } from "../src/testing/UsageProbe.ts"
import * as TestWorktrees from "../src/testing/Worktrees.ts"
import { makeTheme } from "../src/ui/theme.ts"
import { backlog, type Ran, type Setup, scenario } from "./harness.ts"

const command = "scripts/check-fast.sh"

const { settings } = TestAppConfig.appConfig()
/** A project that checks each ticket in its turn alone, none ahead of it. */
const noTrain: Setup = {
  config: { settings: { ...settings, merge: { ...settings.merge, train: 0 } } },
}

/** The machine's sleeps, as a Wake reads them, and how a scripted check notes one. */
const machine = () => {
  const found = Effect.runSync(SubscriptionRef.make<ReadonlyArray<Sleep>>([]))
  /** The machine sleeps `span` from now: the sleep noted, then the TestClock moved over it. */
  const asleep = (span: Duration.Input) =>
    Effect.gen(function* () {
      const from = yield* Clock.currentTimeMillis
      const to = from + Duration.toMillis(Duration.fromInputUnsafe(span))
      yield* SubscriptionRef.update(found, (all) => [...all, { from, to }])
      yield* TestClock.adjust(span)
    })
  /**
   * On the live clock: the machine "slept" from now until a few ms on, the sleep noted as it ends,
   * the clock not moved.
   */
  const asleepLive = Effect.gen(function* () {
    const from = yield* Clock.currentTimeMillis
    yield* Effect.sleep("5 millis")
    const to = yield* Clock.currentTimeMillis
    yield* SubscriptionRef.update(found, (all) => [...all, { from, to }])
  })
  const sleeps = () => Effect.runSync(SubscriptionRef.get(found))
  return { wake: wakeOf(found, Effect.void), asleep, asleepLive, sleeps }
}

type Machine = ReturnType<typeof machine>

const failedCheck = (ran: CheckRun) =>
  new CheckFailed({
    check: "fast",
    command,
    exitCode: 1,
    outputFile: ran.outputFile,
    failingLines: ["error: a.test.ts: expected 1"],
    lastLines: ["error: a.test.ts: expected 1", "1 fail"],
    suites: [],
    suite: null,
    flaky: [],
    flakyCount: 0,
  })

const timedOutCheck = (ran: CheckRun) =>
  new CheckTimedOut({
    check: "fast",
    command,
    timeLimit: Duration.minutes(30),
    outputFile: ran.outputFile,
    failingLines: [],
    lastLines: ["running suite 4"],
    suites: [],
    suite: null,
    flaky: [],
    flakyCount: 0,
  })

const notRunCheck = new CheckNotRun({ check: "fast", command, reason: "it could not start" })

/** A merge check that runs a minute and fails. */
const fails: Scripted = (ran) =>
  Effect.andThen(TestClock.adjust("1 minute"), Effect.fail(failedCheck(ran)))

/** A merge check that runs a minute and passes. */
const passes: Scripted = Effect.as(TestClock.adjust("1 minute"), {
  ...passed("fast"),
  command,
})

/** A check during which the machine sleeps `span`, and that then does as `then` does. */
const across =
  (m: Machine, span: Duration.Input, then: (ran: CheckRun) => Effect.Effect<never, CheckError>) =>
  (ran: CheckRun): Effect.Effect<CheckResult, CheckError> =>
    Effect.andThen(Effect.andThen(TestClock.adjust("1 minute"), m.asleep(span)), then(ran))

const failure = (ran: CheckRun) => Effect.fail(failedCheck(ran))

/** The scenario's value, or a test failure saying why it gave none. */
const resultOf = <A>(ran: Ran<A>): A => {
  if (Exit.isFailure(ran.exit)) throw new Error(`the scenario failed: ${ran.exit.cause}`)
  return ran.exit.value
}

const phasesOf = (state: State): Record<string, TicketPhase> =>
  Object.fromEntries([...state.tickets.values()].map((entry) => [entry.ticket, entry.phase]))

/** Another ticket's merge, landing on main while the ticket ran, so the ticket is rebased. */
const moveMain = (files: Files = { "main.txt": "moved\n" }) =>
  Effect.gen(function* () {
    const repository = yield* Repository
    yield* repository.commit(repository.dir, "Land something else", files)
  })

/**
 * A ticket its worker finished: its worktree on tutti/<id> with a commit naming it, closed in Beads,
 * Working in the ledger.
 */
const finished = (id: TicketId, files: Files) =>
  Effect.gen(function* () {
    const git = yield* Git
    const repository = yield* Repository
    const worktree = yield* (yield* Worktrees).prepare(id)
    yield* git.addWorktree(repository.dir, worktree.path, { branch: worktree.branch, base: "main" })
    yield* repository.commit(worktree.path, `Do ${id} (${id})`, files)
    yield* (yield* Beads).close(id, "done")
    const ledger = yield* Ledger
    yield* ledger.transition(id, Move.Ready(), { title: `Ticket ${id}` })
    yield* ledger.transition(id, Move.Dispatched())
    return {
      id,
      title: `Ticket ${id}`,
      branch: worktree.branch,
      worktree: worktree.path,
    } satisfies FinishedTicket
  })

const a = "a" as TicketId

/**
 * Merges ticket `a`, behind main, its merge checks scripted by `fast` of the machine given, with
 * that machine's Wake.
 */
const mergeA = async (fast: (m: Machine) => ReadonlyArray<Scripted>) => {
  const m = machine()
  const ran = await scenario(
    { backlog: backlog().ticket("a").seeds, ...noTrain, checks: { fast: fast(m) } },
    Effect.gen(function* () {
      const queue: MergeQueue = yield* makeQueue({ repo: "/repo", base: "main" })
      const ticket = yield* finished(a, { "a.txt": "a\n" })
      yield* moveMain()
      yield* queue.offer(ticket)
      yield* queue.settled
      return phasesOf(yield* (yield* Ledger).current)
    }).pipe(Effect.provide(Ledger.layer), Effect.provideService(Wake, m.wake)),
  )
  return { ran, sleeps: m.sleeps() }
}

const fastRuns = (ran: Ran<unknown>) => ran.checkRuns.filter((run) => run.check === "fast")

/** The check records of `ticket`'s checks of `suite` (not its setups). */
const checkRecords = (ran: Ran<unknown>, ticket: string, suite?: string) =>
  ran.events.filter(
    (record) =>
      record.kind === "check" &&
      record.ticket === ticket &&
      record.suite !== "setup" &&
      (suite === undefined || record.suite === suite),
  )

const infoTexts = (ran: Ran<unknown>, ticket: string) =>
  ran.events.flatMap((record) =>
    record.kind === "info" && record.ticket === ticket ? [record.text as string] : [],
  )

const sleptRerun = (id: string, sleeps: ReadonlyArray<Sleep>) =>
  `${id}'s check '${command}' failed while the machine slept (${sleepTimes(sleeps)}): its tests' own time limits may count a sleep, so it runs once more`

const sleptAgain = (id: string, sleeps: ReadonlyArray<Sleep>) =>
  `${id}'s check '${command}' failed again while the machine slept again (${sleepTimes(sleeps)}), so it may not be a real failure`

const checksFailedWarns = (ran: Ran<unknown>) =>
  ran.events.filter(
    (record) => record.kind === "warn" && record.ticket === "a" && "detail" in record,
  )

describe("a ticket's merge check that failed while the machine slept", () => {
  test("criterion 1: runs once more at once, saying so on the ticket, and its pass merges", async () => {
    const { ran, sleeps } = await mergeA((m) => [across(m, "20 minutes", failure), passes])
    const phases = resultOf(ran)
    expect(phases.a?._tag).toBe("Done")
    expect(sleeps).toHaveLength(1)
    expect(fastRuns(ran)).toHaveLength(2)
    expect(infoTexts(ran, "a")).toContain(sleptRerun("a", sleeps))
    // Nothing came of the first failure: no CHECKS_FAILED, no warning of it.
    expect(ran.log.some((line) => line.includes("CHECKS_FAILED"))).toBe(false)
    expect(checksFailedWarns(ran)).toEqual([])
  })

  test("criterion 1: the info record comes between the first run's check record and the rerun's", async () => {
    const { ran, sleeps } = await mergeA((m) => [across(m, "20 minutes", failure), passes])
    resultOf(ran)
    const said = ran.events.findIndex(
      (record) => record.kind === "info" && record.text === sleptRerun("a", sleeps),
    )
    const checks = ran.events.flatMap((record, i) =>
      record.kind === "check" && record.ticket === "a" && record.suite !== "setup" ? [i] : [],
    )
    expect(said).toBeGreaterThan(-1)
    expect(checks).toHaveLength(2)
    expect(checks[0] as number).toBeLessThan(said)
    expect(said).toBeLessThan(checks[1] as number)
  })

  test("criterion 1: names each sleep during it, as slept.ts's sleepTimes does", async () => {
    const { ran, sleeps } = await mergeA((m) => [
      (ran) =>
        Effect.andThen(
          Effect.andThen(m.asleep("15 minutes"), TestClock.adjust("1 minute")),
          across(m, "9 minutes", failure)(ran),
        ),
      passes,
    ])
    expect(resultOf(ran).a?._tag).toBe("Done")
    expect(sleeps).toHaveLength(2)
    expect(infoTexts(ran, "a")).toContain(sleptRerun("a", sleeps))
  })

  test("criterion 1: a rerun's failure is the check's failure, set aside as before", async () => {
    const { ran } = await mergeA((m) => [across(m, "20 minutes", failure), fails])
    expect(resultOf(ran).a).toEqual(
      expect.objectContaining({ _tag: "Review", why: "CHECKS_FAILED" }),
    )
    expect(fastRuns(ran)).toHaveLength(2)
  })

  test("criterion 4: each run writes its own check record: a rerun gives two", async () => {
    const { ran } = await mergeA((m) => [across(m, "20 minutes", failure), passes])
    resultOf(ran)
    const records = checkRecords(ran, "a")
    expect(records).toHaveLength(2)
    expect(records.map((record) => record.kind === "check" && record.result)).toEqual([
      "failed",
      "passed",
    ])
    expect(records.every((record) => record.kind === "check" && record.command === command)).toBe(
      true,
    )
  })
})

describe("criterion 3: a merge check is rerun at most once", () => {
  test("criterion 3: a rerun that fails across a sleep again is the failure, never run a third time, its info naming the rerun's sleeps", async () => {
    const { ran, sleeps } = await mergeA((m) => [
      across(m, "20 minutes", failure),
      across(m, "30 minutes", failure),
      passes,
    ])
    expect(resultOf(ran).a).toEqual(
      expect.objectContaining({ _tag: "Review", why: "CHECKS_FAILED" }),
    )
    expect(sleeps).toHaveLength(2)
    expect(fastRuns(ran)).toHaveLength(2)
    expect(checkRecords(ran, "a")).toHaveLength(2)
    const said = infoTexts(ran, "a")
    expect(said).toContain(sleptRerun("a", sleeps.slice(0, 1)))
    expect(said).toContain(sleptAgain("a", sleeps.slice(1)))
  })

  test("criterion 3: a rerun that fails with no sleep says nothing of sleeping again", async () => {
    const { ran } = await mergeA((m) => [across(m, "20 minutes", failure), fails, passes])
    expect(resultOf(ran).a?._tag).toBe("Review")
    expect(fastRuns(ran)).toHaveLength(2)
    expect(infoTexts(ran, "a").some((text) => text.includes("slept again"))).toBe(false)
  })
})

describe("criterion 2: a merge check not run again", () => {
  test("criterion 2, failure: one with no sleep during it runs once, one check record", async () => {
    const { ran } = await mergeA(() => [fails, passes])
    expect(resultOf(ran).a).toEqual(
      expect.objectContaining({ _tag: "Review", why: "CHECKS_FAILED" }),
    )
    expect(fastRuns(ran)).toHaveLength(1)
    expect(checkRecords(ran, "a")).toHaveLength(1)
    expect(infoTexts(ran, "a").some((text) => text.includes("runs once more"))).toBe(false)
  })

  test("criterion 2, failure: a sleep before it started doesn't count", async () => {
    const m = machine()
    const ran = await scenario(
      { backlog: backlog().ticket("a").seeds, ...noTrain, checks: { fast: [fails, passes] } },
      Effect.gen(function* () {
        const queue = yield* makeQueue({ repo: "/repo", base: "main" })
        const ticket = yield* finished(a, { "a.txt": "a\n" })
        yield* moveMain()
        yield* m.asleep("40 minutes")
        yield* TestClock.adjust("1 minute")
        yield* queue.offer(ticket)
        yield* queue.settled
        return phasesOf(yield* (yield* Ledger).current)
      }).pipe(Effect.provide(Ledger.layer), Effect.provideService(Wake, m.wake)),
    )
    expect(resultOf(ran).a?._tag).toBe("Review")
    expect(m.sleeps()).toHaveLength(1)
    expect(fastRuns(ran)).toHaveLength(1)
    expect(checkRecords(ran, "a")).toHaveLength(1)
  })

  test("criterion 2, failure: one that timed out across a sleep isn't run again", async () => {
    const { ran } = await mergeA((m) => [
      across(m, "20 minutes", (ran) => Effect.fail(timedOutCheck(ran))),
      passes,
    ])
    expect(resultOf(ran).a).toEqual(
      expect.objectContaining({ _tag: "Review", why: "CHECKS_FAILED" }),
    )
    expect(fastRuns(ran)).toHaveLength(1)
    expect(checkRecords(ran, "a")).toHaveLength(1)
  })

  test("criterion 2, failure: one not run across a sleep isn't run again", async () => {
    const { ran } = await mergeA((m) => [
      across(m, "20 minutes", () => Effect.fail(notRunCheck)),
      passes,
    ])
    expect(resultOf(ran).a?._tag).not.toBe("Done")
    expect(fastRuns(ran)).toHaveLength(1)
    expect(checkRecords(ran, "a")).toHaveLength(1)
  })
})

// The early check (criterion 5).

const t1 = "t-1" as TicketId

/**
 * A ticket its worker is working on: its worktree on tutti/<id> with a commit naming it, saved in
 * the Store, Working in the ledger.
 */
const working = (id: TicketId) =>
  Effect.gen(function* () {
    const git = yield* Git
    const repository = yield* Repository
    const worktree = yield* Effect.orDie((yield* Worktrees).prepare(id))
    yield* Effect.orDie(
      git.addWorktree(repository.dir, worktree.path, { branch: worktree.branch, base: "main" }),
    )
    yield* repository.commit(worktree.path, `Do ${id} (${id})`, { [`${id}.txt`]: `${id}\n` })
    yield* Effect.orDie(
      (yield* Store).saveSession(id, {
        session: `s-${id}`,
        worktree: worktree.path,
        branch: worktree.branch,
      }),
    )
    const ledger = yield* Ledger
    yield* ledger.transition(id, Move.Ready(), { title: `Ticket ${id}` })
    yield* ledger.transition(id, Move.Dispatched())
  })

const earlyDetails = (events: ReadonlyArray<EventRecord>, id: string) =>
  events.flatMap((record) =>
    record.kind === "early_check" && record.ticket === id ? [record.detail as string] : [],
  )

/** Waits, turn by turn, until `id`'s early check passed or failed. */
const ended = (id: TicketId, captured: () => Effect.Effect<ReadonlyArray<EventRecord>>) =>
  Effect.gen(function* () {
    for (let turns = 0; turns < 20_000; turns++) {
      const details = earlyDetails(yield* captured(), id)
      if (details.includes("passed") || details.includes("failed")) return
      yield* Effect.yieldNow
    }
    return yield* Effect.die(new Error(`${id}'s early check didn't end`))
  })

/** Lets the fibers forked run as far as they go. */
const settle = Effect.gen(function* () {
  for (let turns = 0; turns < 200; turns++) yield* Effect.yieldNow
})

/** An early check of t-1, its checks scripted by `fast` of the machine given, with its Wake. */
const earlyT1 = async (fast: (m: Machine) => ReadonlyArray<Scripted>) => {
  const m = machine()
  const ran = await scenario(
    { backlog: backlog().ticket("t-1").seeds, checks: { fast: fast(m) } },
    Effect.gen(function* () {
      const captured = yield* Captured
      const early = yield* makeEarly({ repo: "/repo", base: "main", setup: Effect.succeed(null) })
      yield* working(t1)
      yield* moveMain()
      yield* early.called(t1)
      yield* ended(t1, () => captured.records)
      yield* settle
    }).pipe(Effect.provide(Ledger.layer), Effect.provideService(Wake, m.wake)),
  )
  resultOf(ran)
  return { ran, sleeps: m.sleeps() }
}

const earlySleptRerun = (id: string, sleeps: ReadonlyArray<Sleep>) =>
  `${id}'s early check '${command}' failed while the machine slept (${sleepTimes(sleeps)}): its tests' own time limits may count a sleep, so it runs once more`

describe("criterion 5: an early check that failed while the machine slept", () => {
  test("criterion 5: runs once more, saying so on the ticket, and a pass on its rerun is an early pass", async () => {
    const { ran, sleeps } = await earlyT1((m) => [across(m, "20 minutes", failure), passes])
    expect(sleeps).toHaveLength(1)
    expect(fastRuns(ran)).toHaveLength(2)
    expect(infoTexts(ran, t1)).toContain(earlySleptRerun(t1, sleeps))
    const details = earlyDetails(ran.events, t1)
    expect(details).toContain("passed")
    expect(details).not.toContain("failed")
  })

  test("criterion 5, criterion 4: each run of the early check writes its own check record", async () => {
    const { ran } = await earlyT1((m) => [across(m, "20 minutes", failure), passes])
    const records = checkRecords(ran, t1, "early")
    expect(records.map((record) => record.kind === "check" && record.result)).toEqual([
      "failed",
      "passed",
    ])
  })

  test("criterion 5: a failure on its rerun is dropped as before, never run a third time", async () => {
    const { ran } = await earlyT1((m) => [
      across(m, "20 minutes", failure),
      across(m, "30 minutes", failure),
      passes,
    ])
    expect(fastRuns(ran)).toHaveLength(2)
    const details = earlyDetails(ran.events, t1)
    expect(details).toContain("failed")
    expect(details).not.toContain("passed")
    expect(ran.sent.filter((each) => each._tag === "Message")).toEqual([])
  })

  test("criterion 5, failure: one with no sleep during it isn't run again", async () => {
    const { ran } = await earlyT1(() => [fails, passes])
    expect(fastRuns(ran)).toHaveLength(1)
    expect(earlyDetails(ran.events, t1)).toContain("failed")
    expect(infoTexts(ran, t1).some((text) => text.includes("runs once more"))).toBe(false)
  })
})

// --overnight's pre-flight merge check on the base (criterion 6), on the live clock.

const theme = makeTheme(tuttiScheme, {
  appearance: "dark",
  depth: "256",
  noColor: true,
  styled: false,
})

const project = () => realpathSync(mkdtempSync(join(tmpdir(), "tutti-check-sleep-")))

const goodConfig = (repo: string, setup: string | null = null): AppConfigValue => {
  const base = TestAppConfig.appConfig({}, repo)
  return {
    ...base,
    overnight: true,
    keepAwake: true,
    autoAnswer: Duration.zero,
    settings: {
      ...base.settings,
      concurrent: 2,
      workers: { ...base.settings.workers, ticket_limit: Duration.hours(2) },
      checks: { ...base.settings.checks, setup: { ...base.settings.checks.setup, command: setup } },
    },
  }
}

const startedOf = (config: AppConfigValue): Started => ({
  config,
  base: "main",
  prompt: { text: "Work on TICKET_ID.", file: null },
  mcp: { servers: [], note: noServersNote },
  account: {
    ...TestAccount.accountProbe(config),
    permissionMode: {
      requested: config.settings.workers.permission_mode,
      inEffect: config.settings.workers.permission_mode,
    },
  },
  organs: { _tag: "AgentSdk" },
  warnings: [],
})

const quietNight: Night = {
  platform: "darwin",
  cores: 12,
  awake: { _tag: "Command", command: { command: "caffeinate", args: ["-i"] } },
  battery: null,
  kernel: Effect.succeed({ ...unknownKernel, cores: 10, load1: 1, pressure: "normal" }),
  processes: Effect.succeed([]),
  disk: () => Effect.succeed({ free: 100 * gb, where: "/work" }),
  otherRuns: Effect.succeed([]),
  claudeSettings: "/nonexistent/.claude/settings.json",
  probeAccount: (config) =>
    Effect.succeed({
      ...TestAccount.accountProbe(config),
      permissionMode: {
        requested: config.settings.workers.permission_mode,
        inEffect: config.settings.workers.permission_mode,
      },
    }),
}

/** A pre-flight check that "sleeps" as it runs, then fails. */
const liveFailsAcross =
  (m: Machine) =>
  (ran: CheckRun): Effect.Effect<CheckResult, CheckError> =>
    Effect.andThen(m.asleepLive, Effect.fail(failedCheck(ran)))

/** Runs the pre-flight with the merge check on the base (and its setup) scripted, with m's Wake. */
const runPreflight = async (
  script: (m: Machine) => TestChecks.Script,
  setup: string | null = null,
) => {
  const m = machine()
  const repo = project()
  const config = goodConfig(repo, setup)
  const printed: Array<string> = []
  const runs: Array<CheckRun> = []
  const printer = makePrinter(
    { write: (text) => printed.push(text), columns: () => 400, tty: false },
    theme,
  )
  const layers = Layer.mergeAll(
    TestBeads.layer([{ id: "tut-1", title: "Ready work" }]),
    probeLayer([]),
    TestGit.layer({ dir: config.repo }),
    TestWorktrees.layer(),
    TestChecks.layer(script(m), runs),
  ).pipe(
    Layer.provideMerge(logLayer()),
    Layer.provideMerge(TestAppConfig.layer(config)),
    Layer.provideMerge(BunServices.layer),
  )
  const outcome = await Effect.runPromise(
    Effect.gen(function* () {
      const cleared = yield* preflight({
        started: startedOf(config),
        update: updateTemplates,
        night: quietNight,
        say: { ...printer, theme },
        ask: Option.none(),
        puts: false,
        force: false,
      })
      return { cleared, logged: yield* texts }
    }).pipe(Effect.provide(layers), Effect.provideService(Wake, m.wake)),
  )
  const lines = printed.join("").split("\n")
  const base = lines.filter((line) => line.includes("the merge check"))
  return { ...outcome, printed: lines, base, runs, sleeps: m.sleeps() }
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")

const preflightRerunLine = (sleeps: ReadonlyArray<Sleep>) =>
  new RegExp(
    `^overnight pre-flight: the merge check '${escaped(command)}' failed on main at [0-9a-f]{7} while the machine slept \\(${escaped(sleepTimes(sleeps))}\\): its tests' own time limits may count a sleep, so it runs once more$`,
  )

describe("criterion 6: --overnight's pre-flight merge check on the base that failed while the machine slept", () => {
  test("criterion 6: runs once more, the log saying why, and its pass says it ran once more", async () => {
    const { logged, base, runs, sleeps } = await runPreflight((m) => ({
      fast: [liveFailsAcross(m), { ...passed("fast"), command }],
    }))
    expect(sleeps).toHaveLength(1)
    expect(runs.filter((run) => run.check === "fast")).toHaveLength(2)
    expect(logged.some((text) => preflightRerunLine(sleeps).test(text))).toBe(true)
    expect(
      base.some((line) =>
        new RegExp(
          `the merge check '${escaped(command)}' passes on main at [0-9a-f]{7} \\([^)]*\\), run once more: it failed while the machine slept$`,
        ).test(line),
      ),
    ).toBe(true)
    expect(base.some((line) => line.includes("✓ the merge check"))).toBe(true)
  })

  test("criterion 6: a second failure across a sleep fails the check, naming the rerun's sleeps", async () => {
    const { cleared, base, runs, sleeps } = await runPreflight((m) => ({
      fast: [liveFailsAcross(m), liveFailsAcross(m), { ...passed("fast"), command }],
    }))
    expect(runs.filter((run) => run.check === "fast")).toHaveLength(2)
    expect(sleeps).toHaveLength(2)
    expect(cleared._tag).not.toBe("Cleared")
    const failed = base.find((line) => line.includes("✗ the merge check")) ?? ""
    expect(failed).toMatch(
      new RegExp(`the merge check '${escaped(command)}' fails on main at [0-9a-f]{7}`),
    )
    expect(failed).toContain(
      `while the machine slept again (${sleepTimes(sleeps.slice(1))}), so it may not be a real failure`,
    )
  })

  test("criterion 6: a second failure with no sleep fails the check as before, naming no sleep", async () => {
    const { cleared, base, runs } = await runPreflight((m) => ({
      fast: [liveFailsAcross(m), (ran) => Effect.fail(failedCheck(ran))],
    }))
    expect(runs.filter((run) => run.check === "fast")).toHaveLength(2)
    expect(cleared._tag).not.toBe("Cleared")
    const failed = base.find((line) => line.includes("✗ the merge check")) ?? ""
    expect(failed).toMatch(
      new RegExp(`the merge check '${escaped(command)}' fails on main at [0-9a-f]{7}`),
    )
    expect(failed).not.toContain("slept again")
  })

  test("criterion 6, failure: one with no sleep during it runs once", async () => {
    const { cleared, logged, runs } = await runPreflight(() => ({
      fast: [(ran) => Effect.fail(failedCheck(ran)), { ...passed("fast"), command }],
    }))
    expect(runs.filter((run) => run.check === "fast")).toHaveLength(1)
    expect(cleared._tag).not.toBe("Cleared")
    expect(logged.some((text) => text.includes("runs once more"))).toBe(false)
  })

  test("criterion 6, failure: a failed setup isn't run again", async () => {
    const setupCommand = "scripts/setup.sh"
    const { cleared, runs } = await runPreflight(
      (m) => ({
        setup: [
          (ran) =>
            Effect.andThen(
              m.asleepLive,
              Effect.fail(
                new CheckFailed({
                  ...failedCheck(ran),
                  check: "setup",
                  command: setupCommand,
                }),
              ),
            ),
        ],
        fast: [{ ...passed("fast"), command }],
      }),
      setupCommand,
    )
    expect(runs.filter((run) => run.check === "setup")).toHaveLength(1)
    expect(runs.filter((run) => run.check === "fast")).toHaveLength(0)
    expect(cleared._tag).not.toBe("Cleared")
  })

  test("criterion 6: the pre-flight's services give the live Wake", async () => {
    const repo = project()
    const provided = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(preflightLayers(startedOf(goodConfig(repo))))
          return Context.getOption(context, Wake)
        }),
      ),
    )
    // The default Wake notices no sleep; a run's layers give the live one in its place.
    expect(Option.isSome(provided)).toBe(true)
    if (Option.isSome(provided)) expect(provided.value).not.toBe(Wake.defaultValue())
  })
})

// Criterion 7 (the full check goes on as tutti-ubbq made it) is test/fullcheck-sleep-rerun.test.ts,
// unchanged.
