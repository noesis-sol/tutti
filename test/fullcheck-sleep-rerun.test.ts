// The full check that failed while the machine slept (§ 5 item 12, tutti-ubbq): a test runner's
// own time limits count a sleep, as tutti's don't, so such a check runs once more before it files
// anything. A second failure files the ticket; one across a sleep again names the sleeps in it.
// Each runs fullCheck itself, in the scenario harness's test layers, with a Wake whose sleeps the
// scripted check notes as it runs, the TestClock moved over them.
import { describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Clock, Duration, Effect, SubscriptionRef } from "effect"
import { TestClock } from "effect/testing"
import type { AppConfigValue } from "../src/core/AppConfig.ts"
import { type FullChecked, fullCheck, fullCheckLabel } from "../src/run/fullcheck.ts"
import { sleepTimes } from "../src/run/slept.ts"
import { CheckFailed, CheckTimedOut } from "../src/services/Checks.ts"
import { type Sleep, Wake, wakeOf } from "../src/services/Wake.ts"
import { appConfig } from "../src/testing/AppConfig.ts"
import type { Seed } from "../src/testing/Beads.ts"
import { type CheckRun, passed, type Scripted } from "../src/testing/Checks.ts"
import { backlog, expectLog, type Ran, scenario } from "./harness.ts"

const folder = (name: string) =>
  realpathSync(mkdtempSync(join(tmpdir(), `tutti-fullcheck-sleep-${name}-`)))

const fullCommand = "scripts/check-full.sh"

/** The settings with a full check and no setup, in the main checkout `repo`. */
const config = (repo: string): Partial<AppConfigValue> => {
  const { settings } = appConfig()
  return {
    repo,
    settings: {
      ...settings,
      checks: {
        ...settings.checks,
        full: { command: fullCommand, timeout: Duration.minutes(60) },
        setup: { ...settings.checks.setup, command: null },
      },
    },
  }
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
  const sleeps = () => Effect.runSync(SubscriptionRef.get(found))
  return { wake: wakeOf(found, Effect.void), asleep, sleeps }
}

/** A full check that prints its output to its file and fails in the suite e2e. */
const failure = (ran: CheckRun) =>
  Effect.suspend(() => {
    const output = "SUITE: e2e\nFAIL: it broke\n"
    if (ran.outputFd !== undefined) writeSync(ran.outputFd, output)
    return Effect.fail(
      new CheckFailed({
        check: "full",
        command: fullCommand,
        exitCode: 1,
        outputFile: ran.outputFile,
        failingLines: ["FAIL: it broke"],
        lastLines: output.trimEnd().split("\n"),
        suites: ["e2e"],
        suite: "e2e",
        flaky: [],
        flakyCount: 0,
      }),
    )
  })

/** A full check that runs a minute and fails in the suite e2e. */
const fails: Scripted = (ran) => Effect.andThen(TestClock.adjust("1 minute"), failure(ran))

/** A full check that runs a minute and passes. */
const passes: Scripted = Effect.as(TestClock.adjust("1 minute"), passed("full"))

/** A full check during which the machine sleeps `span`, and that then does as `then` does. */
const across =
  (asleep: (span: Duration.Input) => Effect.Effect<void>, span: Duration.Input, then: Scripted) =>
  (ran: CheckRun) =>
    Effect.andThen(
      Effect.andThen(TestClock.adjust("1 minute"), asleep(span)),
      typeof then === "function" ? then(ran) : (then as Effect.Effect<never>),
    )

/** Runs the full check after a run on main, its runs scripted by `full` of the machine given. */
const checks = (
  full: (m: ReturnType<typeof machine>) => ReadonlyArray<Scripted>,
  options: { readonly backlog?: ReadonlyArray<Seed>; readonly before?: number } = {},
) => {
  const m = machine()
  const repo = folder("repo")
  return scenario(
    {
      config: config(repo),
      git: { dir: repo },
      worktrees: { root: folder("worktrees") },
      backlog: options.backlog ?? backlog().seeds,
      checks: { full: full(m) },
    },
    Effect.gen(function* () {
      // A sleep before the full check started, which it doesn't count.
      if (options.before !== undefined) yield* m.asleep(Duration.minutes(options.before))
      yield* TestClock.adjust("1 minute")
      return yield* fullCheck({ base: "main", started: 0 }).pipe(
        Effect.provideService(Wake, m.wake),
      )
    }),
  ).then((ran) => ({ ran, sleeps: m.sleeps() }))
}

const checked = (ran: Ran<FullChecked>): FullChecked => {
  if (ran.exit._tag === "Failure") throw new Error(`the full check failed: ${ran.exit.cause}`)
  return ran.exit.value
}

const fullRuns = (ran: Ran<unknown>) => ran.checkRuns.filter((run) => run.check === "full")

const checkFullTickets = (ran: Ran<unknown>) =>
  ran.issues.filter((issue) => issue.labels.includes(fullCheckLabel))

const rerunLine = (sleeps: ReadonlyArray<Sleep>) =>
  new RegExp(
    `^ {2}FULL_CHECK: 'scripts/check-full\\.sh' failed on main at [0-9a-f]+ while the machine slept \\(${sleepTimes(sleeps)}\\): its tests' own time limits may count a sleep, so it runs once more$`,
  )

describe("a full check that failed while the machine slept", () => {
  test("runs once more, saying why, and passes with no ticket filed", async () => {
    const { ran, sleeps } = await checks((m) => [across(m.asleep, "20 minutes", fails), passes])
    const result = checked(ran)
    expect(result.outcome).toBe("passed")
    expect(fullRuns(ran)).toHaveLength(2)
    expect(sleeps).toHaveLength(1)
    expectLog(ran, [
      rerunLine(sleeps),
      /^ {2}FULL_CHECK passed: 'scripts\/check-full\.sh' on main at [0-9a-f]+ \(\d+m\), run once more: it failed while the machine slept$/,
    ])
    expect(checkFullTickets(ran)).toEqual([])
  })

  test("names each sleep during it, as the SLEPT lines do", async () => {
    const { ran, sleeps } = await checks((m) => [
      across(m.asleep, "15 minutes", across(m.asleep, "9 minutes", fails)),
      passes,
    ])
    expect(sleeps).toHaveLength(2)
    expect(sleepTimes(sleeps)).toContain(", ")
    expectLog(ran, [rerunLine(sleeps)])
    expect(fullRuns(ran)).toHaveLength(2)
  })

  test("a second failure with no sleep during it files the ticket as any failure does", async () => {
    const { ran } = await checks((m) => [across(m.asleep, "20 minutes", fails), fails])
    const result = checked(ran)
    expect(result.outcome).toBe("failed")
    expect(fullRuns(ran)).toHaveLength(2)
    const [ticket, ...more] = checkFullTickets(ran)
    expect(more).toEqual([])
    expect(ticket?.title).toBe("Full check fails: e2e")
    expect(ticket?.description).not.toContain("slept")
    expect(result.text).not.toContain("slept")
    expect(result.filed).toBe(`filed ${ticket?.id}`)
  })

  test("a second failure across a sleep again files the ticket naming the sleeps", async () => {
    const { ran, sleeps } = await checks((m) => [
      across(m.asleep, "20 minutes", fails),
      across(m.asleep, "30 minutes", fails),
    ])
    const result = checked(ran)
    expect(result.outcome).toBe("failed")
    expect(fullRuns(ran)).toHaveLength(2)
    const second = sleepTimes(sleeps.slice(1))
    const [ticket] = checkFullTickets(ran)
    expect(ticket?.description).toContain(
      `It failed while the machine slept, ran once more, and failed while the machine slept again (${second}), so it may not be a real failure: a test's own time limit counts a sleep.`,
    )
    expect(ticket?.description).not.toContain(sleepTimes(sleeps.slice(0, 1)))
    expectLog(ran, [
      rerunLine(sleeps.slice(0, 1)),
      new RegExp(
        `^ {2}FULL_CHECK_FAILED: 'scripts/check-full\\.sh' fails on main at [0-9a-f]+, in the suite e2e, while the machine slept again \\(${second}\\), so it may not be a real failure; the whole output is in .*; filed ${ticket?.id}$`,
      ),
    ])
  })

  test("a ticket open for the suite is noted with the sleeps", async () => {
    const open: Seed = {
      id: "tutti-open",
      title: "Full check fails: e2e",
      labels: [fullCheckLabel],
      status: "open",
    }
    const { ran, sleeps } = await checks(
      (m) => [across(m.asleep, "20 minutes", fails), across(m.asleep, "30 minutes", fails)],
      { backlog: [open] },
    )
    expect(checked(ran).filed).toBe("tutti-open is open for it already")
    const noted = ran.issues.find((issue) => issue.id === "tutti-open")
    expect(noted?.notes).toContain(
      `failed while the machine slept again (${sleepTimes(sleeps.slice(1))}), so it may not be a real failure`,
    )
  })
})

describe("a full check that failed with no sleep during it", () => {
  test("runs once and files the ticket as now", async () => {
    const { ran } = await checks(() => [fails, passes])
    expect(checked(ran).outcome).toBe("failed")
    expect(fullRuns(ran)).toHaveLength(1)
    expect(checkFullTickets(ran)).toHaveLength(1)
    expect(ran.log.join("\n")).not.toContain("runs once more")
  })

  test("a sleep before it started doesn't count", async () => {
    const { ran, sleeps } = await checks(() => [fails, passes], { before: 40 })
    expect(sleeps).toHaveLength(1)
    expect(checked(ran).outcome).toBe("failed")
    expect(fullRuns(ran)).toHaveLength(1)
  })

  test("one that timed out across a sleep isn't run again: tutti's limit doesn't count it", async () => {
    const { ran } = await checks((m) => [
      across(
        m.asleep,
        "20 minutes",
        new CheckTimedOut({
          check: "full",
          command: fullCommand,
          timeLimit: Duration.minutes(60),
          outputFile: "check-full.log",
          failingLines: [],
          lastLines: [],
          suites: ["e2e"],
          suite: "e2e",
          flaky: [],
          flakyCount: 0,
        }),
      ),
      passes,
    ])
    expect(checked(ran).outcome).toBe("timed out")
    expect(fullRuns(ran)).toHaveLength(1)
  })
})

describe("Wake's sleepsSince", () => {
  test("gives the sleeps that ended after the instant, a sleep it spans among them", async () => {
    const found = await Effect.runPromise(
      Effect.gen(function* () {
        const ref = yield* SubscriptionRef.make<ReadonlyArray<Sleep>>([
          { from: 0, to: 100 },
          { from: 200, to: 300 },
          { from: 400, to: 500 },
        ])
        const wake = wakeOf(ref, Effect.void)
        return {
          all: yield* wake.sleepsSince(0),
          spanned: yield* wake.sleepsSince(250),
          none: yield* wake.sleepsSince(500),
        }
      }),
    )
    expect(found.all).toHaveLength(3)
    expect(found.spanned).toEqual([
      { from: 200, to: 300 },
      { from: 400, to: 500 },
    ])
    expect(found.none).toEqual([])
  })
})
