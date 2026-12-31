// The setup before the merge check (§ 5 item 7, § 5.1's Merging{setup}, § 8.4's checks.setup). A
// finished ticket's worktree has the dependencies its worker installed (node_modules, a virtualenv)
// for the code as it closed the ticket. Its rebase onto the base can bring in a lockfile another
// ticket changed meanwhile, and the check would then run the rebased code against the old
// dependencies and fail on code the ticket never touched. So before the check on a rebased branch,
// the setup command (checks.setup.command, such as bun install) runs in the worktree when the
// base's commits since its dependencies were last set up change a file checks.setup.files names;
// when git can't say what they change, it runs anyway. Before the check on a worker's fix of a
// failed check, or on its resolution of a rebase, the worker's own commits count too, as the
// rebase, or the fix, may have changed the dependencies: a fix that changes bun.lock is checked on
// the dependencies it names. It runs within the check's time limit, its whole output in the
// worktree's .tutti/run/setup.log, and a setup that fails fails the check: the ticket is set aside
// as for a failing check (merge.ts).
//
// What a worktree was last set up for is a commit of the base, and one of its branch: the base's
// where its branch left it, and the branch's before its worker's fix or resolution, until a setup in
// this run passes, then the ones that setup was for. A setup that fails leaves them as they were, so
// a recheck, or the next fix, sets up again. The branch's own commits count only after a fix or a
// resolution: those its worker made before it closed the ticket, it installed for itself.
//
// A ticket's new worktree has nothing installed in it, so before its worker starts there the setup
// runs in it too (setUpWorktree), within the merge check's time limit: workers start with their
// dependencies installed, and their first message says so, rather than each installing them itself.
// It runs again in a worktree an earlier attempt left when the last setup there failed or was cut
// short (its mark, .tutti/run/setup.started, is still there), or when its branch has changed a
// file checks.setup.files names since its dependencies were last set up in this run. tutti doesn't
// rebase a reused worktree before its worker starts, so its own commits are all that can change
// one. A setup that fails there isn't the ticket's fault: no worker starts (SETUP_FAILED), and the
// ticket goes back in the queue, open, Waiting{setup}, its worktree and the setup's output kept,
// until a ticket merges, which may bring what the setup needs, or a probe ends a hold for the
// environment (retrySetups). One that fails in a worktree an earlier attempt left commits in sets
// its ticket aside instead (start.ts): those commits may be what breaks it. Setups failing ticket
// after ticket hold the run for the environment, as workers failing at once do (environment.ts),
// each ticket once in a row, and the run's end names the tickets still waiting
// on one (SETUP_WAITS). A merge that changes checks.setup, checks.fast or checks.full in
// .tutti/settings.json has the run use them from then on (takeSettings), and one that changes its requires list has the run check the new
// list before the next ticket starts (requires.ts).
//
// The main checkout gets the same care (setUpCheckout): the merges fast-forward the base there, and
// after one whose commits change a file checks.setup.files names, the setup runs there too, so that
// its dependencies match the base; a failure is a warning, not the ticket's, which merged.
import { unlinkSync } from "node:fs"
import { join } from "node:path"
import { Data, Duration, Effect, Option, Ref, Result } from "effect"
import { AgentHost } from "../agent/AgentHost.ts"
import { AppConfig } from "../core/AppConfig.ts"
import { detail, type Line, Log, line, Tag, ticketLine } from "../core/log.ts"
import { decodeConfig, formatDuration, parseConfigJson } from "../project/configFile.ts"
import { type Requirement, Settings, settingsFile } from "../project/settings.ts"
import { Beads, beadsWhy, type TicketId } from "../services/Beads.ts"
import { Checks, type RunChecks, setupLogName } from "../services/Checks.ts"
import type { EventStream } from "../services/EventStream.ts"
import { Git, type Sha, type StatusEntry } from "../services/Git.ts"
import { checkoutTrackedChanges } from "../services/gitStatus.ts"
import { Store, ticketsIn } from "../services/Store.ts"
import {
  checkRunFolder,
  readRunFile,
  runFolder,
  type TicketWorktree,
  type Worktrees,
  writeRunFile,
} from "../services/Worktrees.ts"
import { settingsGlobMatch } from "../text/glob.ts"
import { gitReads } from "./branch.ts"
import {
  type CheckFailure,
  howFailed,
  loadedOf,
  outputKept,
  outputTo,
  recordedKeeping,
} from "./check.ts"
import { noteWritten } from "./checkWrote.ts"
import { Ledger, type State as LedgerState } from "./ledger.ts"
import type { FinishedTicket, MergeOptions, MergeTarget } from "./mergeShared.ts"
import { Detail, Move } from "./phase.ts"
import { sameRequires } from "./requires.ts"
import { warn } from "./say.ts"

/** The run's setup: its command (null: none), and the globs of the files it reads. */
export interface SetupConf {
  readonly command: string | null
  readonly files: ReadonlyArray<string>
}

/**
 * A ticket whose worktree's setup failed before its worker could start, Waiting{setup}: where the
 * whole output is, whether bd failed to reopen it (it isn't in bd ready then), and how many tickets
 * the run had merged as it failed: one more lets it be taken again.
 */
export interface FailedSetup {
  readonly output: string
  readonly notReopened: boolean
  readonly merged: number
}

/**
 * The file in a worktree's .tutti/run/ that says a setup began there before a worker and hasn't
 * worked since: written before the setup runs, holding `failed` once it fails, and removed once one
 * works. One a quit cut short leaves it empty, its dependencies half installed or missing (npm ci
 * removes node_modules first), and the next run that takes the worktree up runs the setup again.
 */
export const setupMarkName = "setup.started"

/** What the mark holds once the setup it marks failed. */
const failedMark = "failed"

/** The commits the tickets' dependencies were last set up for in a run, and the run's setup. */
export interface SetUps {
  /** The setup as the run has it now: checks.setup, unless a merge committed another (takeSettings). */
  readonly now: Effect.Effect<SetupConf>
  /** The run uses `setup` from now on. */
  take(setup: SetupConf): Effect.Effect<void>
  /**
   * The requires list as the run has it now: the settings', unless a merge committed another
   * (takeSettings).
   */
  readonly requires: Effect.Effect<ReadonlyArray<Requirement>>
  /** The run has `list` as its requires list from now on, due to be checked (requiresDue). */
  takeRequires(list: ReadonlyArray<Requirement>): Effect.Effect<void>
  /**
   * Whether the requires list is due to be checked, a merge having changed it since it was last
   * asked: true once for each change.
   */
  readonly requiresDue: Effect.Effect<boolean>
  /**
   * The branch commit the dependencies in the ticket's worktree were last set up for in this run,
   * before its worker or before its check; undefined when they weren't.
   */
  worktree(id: TicketId): Effect.Effect<Sha | undefined>
  /** The dependencies in the ticket's worktree are set up for its branch at `head` (its worker's). */
  setWorktree(id: TicketId, head: Sha): Effect.Effect<void>
  /** The setup failed in the ticket's worktree before its worker could start (see FailedSetup). */
  failed(id: TicketId, failed: FailedSetup): Effect.Effect<void>
  /** The tickets whose worktree's setup failed before their worker started, the last time it ran. */
  readonly failures: Effect.Effect<ReadonlyMap<string, FailedSetup>>
  /**
   * The base commit the ticket's dependencies were last set up for: `fork`, where its branch left
   * the base, the first time it is asked, until `set` says otherwise.
   */
  from(id: TicketId, fork: Sha): Effect.Effect<Sha>
  /**
   * The branch commit the ticket's dependencies were last set up for, as far as its worker's own
   * commits go: `at`, its branch before its worker's fix or resolution, the first time it is asked,
   * until `set` says otherwise.
   */
  since(id: TicketId, at: Sha): Effect.Effect<Sha>
  /**
   * The ticket's dependencies are now set up for the base at `onto` and its branch at `head`
   * (undefined when git couldn't say).
   */
  set(id: TicketId, onto: Sha, head: Sha | undefined): Effect.Effect<void>
  /**
   * The ticket's dependencies were set up off the base, `why` saying how: on top of the branch
   * ahead of it in the merge queue, its branch since put back (mergetrain.ts). Its next setup runs
   * whatever the base changed, until `set` says otherwise, in a later run too (offBaseKey).
   */
  offBase(id: TicketId, why: string): Effect.Effect<void>
  /** How the ticket's dependencies were set up off the base, if they were, as offBase says. */
  off(id: TicketId): Effect.Effect<string | undefined>
}

/** What a ticket's dependencies were last set up for, of what was asked: the base's commit, its branch's. */
interface SetUpFor {
  readonly base?: Sha
  readonly head?: Sha
  /** Set up off the base: how. */
  readonly off?: string
}

/**
 * The Store metadata key holding how a ticket's dependencies were set up off the base, as offBase
 * says: a run that ends before its next setup leaves it for the next run's.
 */
export const offBaseKey = "set_up_off_base"

/**
 * A run's setups, its setup checks.setup: none yet, but those an earlier run left set up off the
 * base, as state.json says when there is a Store.
 */
export const makeSetUps: Effect.Effect<SetUps, never, AppConfig> = Effect.gen(function* () {
  const { settings } = yield* AppConfig
  const { command, files } = settings.checks.setup
  const store = yield* Effect.serviceOption(Store)
  const setup = yield* Ref.make<SetupConf>({ command, files })
  const requires = yield* Ref.make(settings.requires)
  const requiresDue = yield* Ref.make(false)
  const heads = yield* Ref.make<ReadonlyMap<string, Sha>>(new Map())
  const failures = yield* Ref.make<ReadonlyMap<string, FailedSetup>>(new Map())
  const left = new Map<string, SetUpFor>()
  if (Option.isSome(store)) {
    for (const [id, record] of ticketsIn(yield* store.value.state)) {
      const off = Object.hasOwn(record.metadata, offBaseKey) ? record.metadata[offBaseKey] : null
      if (typeof off === "string" && off !== "") left.set(id, { off })
    }
  }
  const commits = yield* Ref.make<ReadonlyMap<string, SetUpFor>>(left)
  // Writes to state.json, when there is a Store; one that can't be written doesn't.
  const persist = (write: (store: Store["Service"]) => Effect.Effect<void, unknown>) =>
    Option.isSome(store) ? Effect.ignore(write(store.value)) : Effect.void
  const setWorktree = (id: TicketId, head: Sha) =>
    Effect.andThen(
      Ref.update(heads, (now) => new Map(now).set(id, head)),
      Ref.update(failures, (now) => {
        const left = new Map(now)
        left.delete(id)
        return left
      }),
    )
  /** The ticket's `key`, `first` and kept so the first time it is asked. */
  const get = (id: TicketId, key: "base" | "head", first: Sha) =>
    Ref.modify(commits, (setUps): [Sha, ReadonlyMap<string, SetUpFor>] => {
      const was = setUps.get(id)
      const kept = was?.[key]
      if (kept !== undefined) return [kept, setUps]
      return [first, new Map(setUps).set(id, { ...was, [key]: first })]
    })
  return {
    now: Ref.get(setup),
    take: (conf) => Ref.set(setup, conf),
    requires: Ref.get(requires),
    takeRequires: (list) => Effect.andThen(Ref.set(requires, list), Ref.set(requiresDue, true)),
    requiresDue: Ref.getAndSet(requiresDue, false),
    worktree: (id) => Effect.map(Ref.get(heads), (now) => now.get(id)),
    setWorktree,
    failed: (id, failed) => Ref.update(failures, (now) => new Map(now).set(id, failed)),
    failures: Ref.get(failures),
    from: (id, fork) => get(id, "base", fork),
    since: (id, at) => get(id, "head", at),
    set: (id, onto, head) =>
      Effect.gen(function* () {
        const was = yield* Ref.modify(commits, (setUps) => [
          setUps.get(id)?.off,
          new Map(setUps).set(id, head === undefined ? { base: onto } : { base: onto, head }),
        ])
        if (was !== undefined) yield* persist((store) => store.unsetMetadata(id, offBaseKey))
        if (head !== undefined) yield* setWorktree(id, head)
      }),
    offBase: (id, why) =>
      Effect.andThen(
        Ref.update(commits, (setUps) => new Map(setUps).set(id, { ...setUps.get(id), off: why })),
        persist((store) => store.setMetadata(id, offBaseKey, why)),
      ),
    off: (id) => Effect.map(Ref.get(commits), (setUps) => setUps.get(id)?.off),
  } satisfies SetUps
})

/** The files of `files` that one of `globs` matches (settingsGlobMatch). */
export const setupFilesIn = (
  files: ReadonlyArray<string>,
  globs: ReadonlyArray<string>,
): ReadonlyArray<string> =>
  files.filter((file) => globs.some((glob) => settingsGlobMatch(glob, file)))

/** The most files a line names of those the rebase changed. */
export const maxFilesNamed = 5

/** The files for a line: at most maxFilesNamed of them, then how many more. */
export const fileList = (files: ReadonlyArray<string>): string =>
  files.length <= maxFilesNamed
    ? line`${files}`
    : line`${files.slice(0, maxFilesNamed)} and ${files.length - maxFilesNamed} more`

/** How the setup before a ticket's check went. */
export type SetUp = Data.TaggedEnum<{
  /** No setup command is set, or no file it is for changed: nothing ran. */
  Unneeded: Record<never, never>
  /** `after`: its worktree's status read as it ended, if git read one (noteWritten). */
  Passed: { readonly after?: ReadonlyArray<StatusEntry> }
  /** It failed, timed out or couldn't run. */
  Failed: CheckFailure
}>

export const SetUp = Data.taggedEnum<SetUp>()

/**
 * A worker's own commits on the ticket's branch since it closed the ticket, whose changes to a setup
 * file count before their check too: its fix of a failed check, or its resolution of the rebase,
 * made on its branch at `from`.
 */
export interface Fix {
  readonly what: "fix" | "resolution"
  readonly from: Sha
}

/** Where setUp finds a ticket's branch, and what its caller knows of it (setUp says each). */
export interface SetUpOf {
  readonly fork: Sha
  readonly onto: Sha
  readonly fix?: Fix | undefined
  readonly ahead?: boolean
  readonly at?: Sha | undefined
  readonly before?: ReadonlyArray<StatusEntry> | undefined
}

/**
 * Runs the setup command in the ticket's worktree, its branch just rebased onto the base at `onto`
 * from `fork`, when the base's commits since its dependencies were last set up change a file
 * the run's setup files names (setUps.now), or, after its worker's `fix`, the branch's commits since
 * then do, or git can't say whether they do; Merging{setup} while it runs, unless it is for a `fix`
 * (checked again in Fixing or Resolving), or `ahead` of its turn to merge (mergetrain.ts), its
 * branch rebased onto the branch ahead of it at `onto` and its phase left as it is. `at`: the commit
 * its branch is at, as its caller read it just before; it is read here without it. `before`: its
 * worktree's status, as its caller read it just before, nothing having run in it since (noteWritten).
 */
export const setUp = (
  ticket: FinishedTicket,
  options: MergeTarget & Partial<Pick<MergeOptions, "loaded">>,
  setUps: SetUps,
  { fork, onto, fix, ahead = false, at, before }: SetUpOf,
): Effect.Effect<SetUp, never, AppConfig | Checks | Git | Worktrees | Ledger | Log | EventStream> =>
  Effect.gen(function* () {
    const { command, files } = yield* setUps.now
    if (command === null) return SetUp.Unneeded()
    const git = yield* Git
    const from = yield* setUps.from(ticket.id, fork)
    const read = yield* Effect.all(
      {
        changed: Effect.result(git.changedFiles(options.repo, from, onto)),
        head:
          at === undefined
            ? Effect.result(git.revParse(options.repo, ticket.branch))
            : Effect.succeed(Result.succeed(at)),
      },
      gitReads,
    )
    const { changed } = read
    const head = Result.isSuccess(read.head) ? read.head.success : undefined
    const why: Array<string> = []
    const rebased = Result.isSuccess(changed) ? setupFilesIn(changed.success, files) : []
    if (Result.isFailure(changed)) why.push("git could not say what the rebase changed")
    else if (rebased.length > 0) why.push(line`${fileList(rebased)} changed in the rebase`)
    const off = yield* setUps.off(ticket.id)
    if (off !== undefined) why.push(off)
    if (fix !== undefined) {
      const since = yield* setUps.since(ticket.id, fix.from)
      const own =
        head === undefined
          ? undefined
          : yield* Effect.result(git.filesBetween(options.repo, since, head))
      if (own === undefined || Result.isFailure(own)) {
        why.push(line`git could not say what its worker's ${fix.what} changed`)
      } else {
        const hit = setupFilesIn(own.success, files).filter((file) => !rebased.includes(file))
        if (hit.length > 0) why.push(line`${fileList(hit)} changed in its worker's ${fix.what}`)
      }
    }
    if (why.length === 0) return SetUp.Unneeded()
    const what = why.join(" and ")
    if (fix === undefined && !ahead) {
      yield* (yield* Ledger).refine(ticket.id, Detail.Step({ step: "setup" }))
    }
    yield* (yield* Log).write(detail`${ticket.id}: ${what}; running '${command}' before the check`)
    const checks = yield* Checks
    let after: ReadonlyArray<StatusEntry> | undefined
    const { ran, output, kept } = yield* Effect.scoped(
      Effect.gen(function* () {
        const to = yield* outputTo(ticket, setupLogName, "the setup's")
        const { ran, kept } = yield* recordedKeeping(
          "setup",
          ticket.id,
          noteWritten(
            ticket.worktree,
            checks.setup({
              cwd: ticket.worktree,
              ...to,
              before: "fast",
              command,
              ...loadedOf(options.loaded),
            }),
            {
              before,
              read: (status) => {
                after = status
              },
            },
          ),
          { keep: { worktree: ticket.worktree, name: setupLogName } },
        )
        return { ran, output: to.outputFile, kept }
      }),
    )
    if (Result.isFailure(ran)) {
      return SetUp.Failed({ error: ran.failure, output, kept })
    }
    if (ran.success._tag === "NoCheckCommand") return SetUp.Unneeded()
    yield* setUps.set(ticket.id, onto, head)
    return SetUp.Passed(after === undefined ? {} : { after })
  })

/** How the setup before a ticket's worker went. */
export type WorktreeSetUp = Data.TaggedEnum<{
  /** No setup command is set, or the worktree's dependencies are set up already: nothing ran. */
  Unneeded: Record<never, never>
  Passed: Record<never, never>
  /** `command` failed, timed out or couldn't run. */
  Failed: CheckFailure & { readonly command: string }
}>

export const WorktreeSetUp = Data.taggedEnum<WorktreeSetUp>()

/** What the mark of a setup in the worktree holds; undefined when there is none. */
const markIn = (worktree: string): Effect.Effect<string | undefined> =>
  readRunFile(worktree, setupMarkName).pipe(
    Effect.map((text) => text.trim()),
    Effect.orElseSucceed(() => undefined),
  )

/**
 * Removes the mark of the setup under way in the worktree, now that one has worked there; a failure
 * is logged: the setup then runs again when the worktree is next taken up.
 */
const dropMark = (id: TicketId, worktree: string): Effect.Effect<void, never, Log> =>
  Effect.gen(function* () {
    const dropped = yield* Effect.result(
      Effect.andThen(
        checkRunFolder(worktree),
        Effect.try(() => unlinkSync(join(worktree, runFolder, setupMarkName))),
      ),
    )
    if (Result.isSuccess(dropped)) return
    const why = dropped.failure instanceof Error ? dropped.failure.message : `${dropped.failure}`
    yield* (yield* Log).write(
      detail`${id}: the mark of the setup under way in ${worktree} can't be removed: ${why}`,
    )
  })

/** Writes the mark of a setup in the worktree, holding `text`; a failure is logged, not fatal. */
const writeMark = (id: TicketId, worktree: string, text: string): Effect.Effect<void, never, Log> =>
  Effect.gen(function* () {
    const written = yield* Effect.result(writeRunFile(worktree, setupMarkName, text))
    if (Result.isSuccess(written)) return
    yield* (yield* Log).write(
      detail`${id}: the setup under way in ${worktree} can't be marked: ${written.failure.message}`,
    )
  })

/**
 * Runs the run's setup command in the ticket's worktree before its worker starts there, within the
 * merge check's time limit: always in a new one, where nothing is installed; in one an earlier
 * attempt left when the last setup there failed or was cut short (its mark); or when its branch has
 * changed a file the setup reads since its dependencies were last set up in this run, or git can't
 * say whether it has. It records the branch commit it set up for, and the mark says a setup is under
 * way until it works.
 */
export const setUpWorktree = (
  worktree: TicketWorktree,
  setUps: SetUps,
  repo: string,
): Effect.Effect<WorktreeSetUp, never, AppConfig | Checks | Git | Worktrees | Log | EventStream> =>
  Effect.gen(function* () {
    const { command, files } = yield* setUps.now
    if (command === null) return WorktreeSetUp.Unneeded()
    const git = yield* Git
    const { id, path, branch } = worktree
    const at = yield* Effect.result(git.revParse(repo, branch))
    const now = Result.isSuccess(at) ? at.success : undefined
    const mark = worktree.fresh ? undefined : yield* markIn(path)
    let what: string
    if (worktree.fresh) what = line`running '${command}' in its new worktree`
    else if (mark === failedMark) {
      what = line`the last setup in its worktree failed; running '${command}' there again`
    } else if (mark !== undefined) {
      what = line`the last setup in its worktree didn't finish; running '${command}' there again`
    } else {
      const last = yield* setUps.worktree(id)
      if (last === undefined) return WorktreeSetUp.Unneeded()
      const changed =
        now === undefined ? undefined : yield* Effect.result(git.filesBetween(repo, last, now))
      let why: string
      if (changed === undefined || Result.isFailure(changed)) {
        why = "git could not say what changed since its dependencies were last set up"
      } else {
        const hit = setupFilesIn(changed.success, files)
        if (hit.length === 0) return WorktreeSetUp.Unneeded()
        why = line`${fileList(hit)} changed since its dependencies were last set up`
      }
      what = line`${why}; running '${command}' in its worktree`
    }
    yield* (yield* Log).write(detail`${id}: ${what} before its worker starts`)
    yield* writeMark(id, path, "")
    const checks = yield* Checks
    const { ran, output, kept } = yield* Effect.scoped(
      Effect.gen(function* () {
        const to = yield* outputTo({ id, worktree: path }, setupLogName, "the setup's")
        const { ran, kept } = yield* recordedKeeping(
          "setup",
          id,
          checks.setup({ cwd: path, ...to, before: "fast", command }),
          { keep: { worktree: path, name: setupLogName } },
        )
        return { ran, output: to.outputFile, kept }
      }),
    )
    if (Result.isFailure(ran)) {
      yield* writeMark(id, path, failedMark)
      return WorktreeSetUp.Failed({ command, error: ran.failure, output, kept })
    }
    if (now !== undefined) yield* setUps.setWorktree(id, now)
    yield* dropMark(id, path)
    return WorktreeSetUp.Passed()
  })

/**
 * Runs the run's setup command in the main checkout after ticket `id`'s merge, from `onto`, where
 * the base was, to `at`, the commit the fast-forward put it at, when the merge's commits change a
 * file the setup reads (setUps.now), or git can't say what they change. The merges fast-forward
 * the base there but installed nothing for it, so its dependencies stayed at what was last installed
 * by hand: on 2026-11-09 the main checkout still had OpenTUI 0.7.0 a week after a merge bumped it to
 * 0.8.1, and a test failed there on every run (tutti-b45i). It runs within the merge check's time
 * limit, its whole output in the main checkout's .tutti/run/setup.log, a failure's copy kept as a
 * check's (keptChecks.ts). What it leaves running in the main checkout is left (leaveStrays): people
 * and tutti's own git and bd run there, where a check that doesn't pass in a worktree has what it
 * left stopped. The ticket is merged whatever it does: a failure is a SETUP warning that
 * the main checkout's dependencies are behind, naming the output; so are uncommitted changes to
 * tracked files it leaves there (an install that rewrites its lockfile), on which the next merge
 * would stop, DIRTY_TREE.
 */
export const setUpCheckout = (
  id: TicketId,
  options: MergeTarget & Partial<Pick<MergeOptions, "loaded">>,
  setUps: SetUps,
  onto: Sha,
  at: Sha,
): Effect.Effect<void, never, AppConfig | Checks | Git | Worktrees | Log | EventStream> =>
  Effect.gen(function* () {
    const { command, files } = yield* setUps.now
    if (command === null) return
    const git = yield* Git
    const { repo, base } = options
    const changed = yield* Effect.result(git.filesBetween(repo, onto, at))
    let why: string
    if (Result.isFailure(changed)) {
      why = "git could not say what its merge changed"
    } else {
      const hit = setupFilesIn(changed.success, files)
      if (hit.length === 0) return
      why = line`${fileList(hit)} changed in its merge`
    }
    yield* (yield* Log).write(
      detail`${id}: ${why}; running '${command}' in the main checkout ${repo}, so that its dependencies match ${base}`,
    )
    const checks = yield* Checks
    const { ran, output, kept } = yield* Effect.scoped(
      Effect.gen(function* () {
        const to = yield* outputTo({ id, worktree: repo }, setupLogName, "the setup's")
        const { ran, kept } = yield* recordedKeeping(
          "setup",
          id,
          checks.setup({
            cwd: repo,
            ...to,
            before: "fast",
            command,
            leaveStrays: true,
            ...loadedOf(options.loaded),
          }),
          { keep: { worktree: repo, name: setupLogName } },
        )
        return { ran, output: to.outputFile, kept }
      }),
    )
    if (Result.isFailure(ran)) {
      const where = outputKept({ output, kept })
      const text = ticketLine(
        Tag.setup,
      )`'${command}' ${howFailed(ran.failure)} in the main checkout ${repo} after ${id}'s merge, so its dependencies are behind ${base}; the whole output is in ${where}. Run it there by hand`
      yield* warn(text, id)
      return
    }
    if (ran.success._tag === "NoCheckCommand") return
    // The fast-forward found no uncommitted change to a tracked file: any now is the setup's.
    const status = yield* Effect.result(git.status(repo))
    if (Result.isFailure(status)) return
    const left = checkoutTrackedChanges(status.success)
    if (left.length === 0) return
    const text = ticketLine(
      Tag.setup,
    )`'${command}' left uncommitted changes to ${fileList(left)} in the main checkout ${repo} after ${id}'s merge; the next merge stops on them, DIRTY_TREE, until they are committed or undone`
    yield* warn(text, id)
  })

/** How many tickets the run has merged. */
export const mergedCount = (state: LedgerState): number =>
  [...state.tickets.values()].filter(
    (entry) => entry.phase._tag === "Done" && entry.phase.outcome._tag === "Merged",
  ).length

/** The ticket whose worktree's setup failed before its worker started: as bd ready gave it. */
export interface SetupTicket {
  readonly id: TicketId
  readonly title: string
  /** Its status in bd ready; open unless given. */
  readonly status?: string
}

/**
 * Puts the ticket back in the queue, as `failed` says its worktree's setup failed before its
 * worker could start: its environment failed, not the ticket, so it isn't set aside. It is reopened
 * when bd ready gave it in another status, its worktree kept with the setup's whole output, and it
 * is Waiting{setup}, out of the run until a ticket merges or a probe ends a hold for the
 * environment (retrySetups): taken again at once, it would fail again.
 */
export const leaveSetupFailed = (
  ticket: SetupTicket,
  worktree: string,
  failed: Data.TaggedEnum.Value<WorktreeSetUp, "Failed">,
  setUps: SetUps,
): Effect.Effect<void, never, Beads | Ledger | Log | EventStream> =>
  Effect.gen(function* () {
    const beads = yield* Beads
    const ledger = yield* Ledger
    const { id } = ticket
    const { command } = failed
    const output = outputKept(failed)
    const how = howFailed(failed.error)
    let notReopened = false
    if (ticket.status !== undefined && ticket.status !== "open") {
      const reopened = yield* Effect.result(beads.update(id, { status: "open" }))
      if (Result.isFailure(reopened)) {
        notReopened = true
        const text = ticketLine(
          Tag.reopenFailed,
        )`${id} stays ${ticket.status}, so it won't be back in the queue after its setup failed: ${beadsWhy(reopened.failure)}; reopen it with: bd update ${id} --status open`
        yield* warn(text, id)
      }
    }
    yield* setUps.failed(id, { output, notReopened, merged: mergedCount(yield* ledger.current) })
    yield* Effect.ignore(
      beads.update(id, {
        appendNotes: `tutti: the setup '${command}' ${how} in worktree ${worktree}, so no worker was started; back in the queue (the whole output is in ${output}).`,
      }),
    )
    const text = ticketLine(
      Tag.setupFailed,
    )`'${command}' ${how} in ${worktree} for ${id}; the whole output is in ${output}`
    yield* ledger.transition(id, Move.SetupFailed(), {
      said: [{ kind: "warn", ticket: id, detail: "setup failed", text }],
    })
  })

/**
 * Puts back in the queue, Waiting → Queued, each ticket whose worktree's setup failed when a ticket
 * has merged since, which may have brought what the setup needs; the tickets it put back. A probe
 * that ends a hold for the environment puts them back too (environment.ts).
 */
export const retrySetups = (
  setUps: SetUps,
): Effect.Effect<ReadonlyArray<string>, never, Ledger | Log> =>
  Effect.gen(function* () {
    const ledger = yield* Ledger
    const failures = yield* setUps.failures
    const back: Array<string> = []
    for (const entry of (yield* ledger.current).tickets.values()) {
      const { phase } = entry
      if (phase._tag !== "Waiting" || phase.for._tag !== "Setup") continue
      const state = yield* ledger.current
      if (mergedCount(state) <= (failures.get(entry.ticket)?.merged ?? -1)) continue
      const queued = [...state.tickets.values()].filter((each) => each.phase._tag === "Queued")
      const moved = yield* ledger.transition(entry.ticket, Move.Requeued(), {
        beside: [{ kind: "queue", queued: queued.length + 1 }],
        lines: [detail`${entry.ticket}: a ticket merged since its setup failed; back in the queue`],
      })
      if (Result.isFailure(moved)) continue
      back.push(entry.ticket)
    }
    return back
  })

/**
 * The tickets still waiting on the setup that failed in their worktrees, Waiting{setup}, with where
 * each one's output is: those bd failed to reopen, which aren't in bd ready, left out.
 */
export const setupWaiting = (
  state: LedgerState,
  failures: ReadonlyMap<string, FailedSetup>,
): ReadonlyArray<readonly [id: TicketId, output: string]> =>
  [...state.tickets.values()].flatMap((entry) => {
    const failed = failures.get(entry.ticket)
    return entry.phase._tag === "Waiting" &&
      entry.phase.for._tag === "Setup" &&
      failed !== undefined &&
      !failed.notReopened
      ? [[entry.ticket, failed.output] as const]
      : []
  })

/**
 * What the run's end line adds for the tickets waiting on a setup that failed (setupWaiting):
 * `; SETUP_WAITS: …`, naming them and where each one's output is; "" for none.
 */
export const setupWaitsPart = (waiting: ReadonlyArray<readonly [string, string]>): string => {
  if (waiting.length === 0) return ""
  const ids = waiting.map(([id]) => id)
  const outputs = waiting.map(([, output]) => output)
  if (waiting.length === 1) {
    return line`; ${Tag.setupWaits}: ${ids} waits on the setup that failed in its worktree (the whole output is in ${outputs}); fix the setup, then run again`
  }
  return line`; ${Tag.setupWaits}: ${ids} wait on the setups that failed in their worktrees (the whole output is in ${outputs}); fix the setup, then run again`
}

/**
 * What the worker handed `stop`'s rebase back to resolve is told of the setup, and what its
 * RESOLVING line adds: to run it once the rebase has finished, before the tests, when the base's
 * commits the rebase brings in change a file the setup reads, or git can't say whether they do; ""
 * for both when they change none, or there is no setup. Its tests would otherwise run on
 * dependencies set up for the code before the rebase ("Cannot find module"). tutti runs the setup
 * itself before it checks the resolution (setUp).
 */
export const setupToResolve = (
  stop: { readonly ticket: FinishedTicket; readonly fork: Sha; readonly onto: Sha },
  options: MergeTarget,
  setUps: SetUps,
): Effect.Effect<{ readonly prompt: string; readonly told: Line }, never, Git> =>
  Effect.gen(function* () {
    const none = { prompt: "", told: "" as Line }
    const { command, files } = yield* setUps.now
    if (command === null) return none
    const from = yield* setUps.from(stop.ticket.id, stop.fork)
    const changed = yield* Effect.result((yield* Git).changedFiles(options.repo, from, stop.onto))
    let why: string
    if (Result.isFailure(changed)) {
      why =
        "git could not say whether the rebase brings in a change to the files the project's setup reads"
    } else {
      const hit = setupFilesIn(changed.success, files)
      if (hit.length === 0) return none
      why = line`the rebase brings in a change to ${fileList(hit)}, which the project's setup reads`
    }
    return {
      prompt:
        `As ${why}, once the rebase has finished run the setup, '${command}', in the foreground ` +
        "before the check, so that it runs on dependencies set up for the rebased code. ",
      told: line`; told to run '${command}' once the rebase has finished, as ${why}`,
    }
  })

/** What a worker is told of its worktree's dependencies: how they are installed; "" without a setup. */
export const setupNote = (command: string | null): string =>
  command === null
    ? ""
    : `This worktree's dependencies are installed with '${command}'. Run it again only after ` +
      "changing a file it reads, such as a manifest or a lockfile."

/** The setup command for a line: quoted, or `none`. */
const setupSaid = (command: string | null): string => (command === null ? "none" : `'${command}'`)

/** Whether `a` and `b` run the same command within the same time limit. */
const sameCheck = (a: RunChecks["fast"], b: RunChecks["fast"]): boolean =>
  a.command === b.command && Duration.equals(a.timeout, b.timeout)

/** The settings in .tutti/settings.json at commit `at` of `repo`, or why they can't be read. */
export const settingsAt = (
  repo: string,
  at: Sha,
): Effect.Effect<Result.Result<Settings, string>, never, Git> =>
  Effect.gen(function* () {
    const read = yield* Effect.result((yield* Git).fileAt(repo, at, settingsFile))
    if (Result.isFailure(read)) return Result.fail(read.failure.message)
    const parsed = parseConfigJson(read.success)
    if (Result.isFailure(parsed)) return Result.fail(`it ${parsed.failure}`)
    const decoded = yield* Effect.result(decodeConfig(Settings, settingsFile, parsed.success))
    if (Result.isSuccess(decoded)) return Result.succeed(decoded.success)
    return Result.fail(
      decoded.failure.problems
        .map((each) => (each.path === "" ? each.message : `${each.path}: ${each.message}`))
        .join("; "),
    )
  })

/**
 * Has the run take checks.setup from .tutti/settings.json as ticket `id`'s merge committed it to the
 * base, when the merge, from `before` to `merged`, the commit it put the base at, changed that file
 * (the base read when not given): a setup set during the run counts
 * from then on, as the environment ticket a spec's breakdown files first sets it for the tickets
 * after it. checks.fast and checks.full too, each where the merge changed its command or time
 * limit (Checks' take), a time limit a flag gave staying (AppConfig's checkTimeoutsFrom), so that the merge checks and the full check after it run them; and these
 * with checks.own to the workers started or resumed from then on (AgentHost's takeChecks). Its
 * requires list too, which the run checks before the next ticket starts (requires.ts),
 * and names to the workers started or resumed from then on (AgentHost's takeRequires). One git
 * can't read, or that doesn't parse, is warned of (SETTINGS_UNREAD), and the setup and the
 * requires list stay as they were.
 */
export const takeSettings = (
  id: TicketId,
  options: MergeTarget,
  setUps: SetUps,
  before: Sha,
  merged?: Sha,
): Effect.Effect<void, never, AppConfig | AgentHost | Checks | Git | Log | EventStream> =>
  Effect.gen(function* () {
    const git = yield* Git
    const logs = yield* Log
    const { repo, base } = options
    const at =
      merged === undefined ? yield* Effect.result(git.revParse(repo, base)) : Result.succeed(merged)
    if (Result.isFailure(at)) return
    const now = at.success
    const changed = yield* Effect.result(git.filesBetween(repo, before, now))
    if (Result.isFailure(changed) || !changed.success.includes(settingsFile)) return
    const was = yield* setUps.now
    const read = yield* settingsAt(repo, now)
    if (Result.isFailure(read)) {
      const text = ticketLine(
        Tag.settingsUnread,
      )`${id}'s merge changed ${settingsFile} on ${base}, but it could not be read: ${read.failure}; the setup stays ${setupSaid(was.command)}, and the checks and the requirements as they were`
      yield* warn(text, id)
      return
    }
    const taken = read.success
    // The merge check and the full check the commit changed, each as it has them, the others as the
    // run has them; both where the settings before it can't be read. A time limit a flag gave stays,
    // whatever the commit has.
    const checks = yield* Checks
    const had = yield* checks.now
    const { checkTimeoutsFrom, settings } = yield* AppConfig
    const earlier = yield* settingsAt(repo, before)
    const runs: { fast: RunChecks["fast"]; full: RunChecks["full"] } = { ...had }
    for (const check of ["fast", "full"] as const) {
      const flag = checkTimeoutsFrom[check]
      const kept = settings.checks[check].timeout
      /** The check as the run takes it: with the flag's time limit where a flag gave one. */
      const asRun = (entry: RunChecks["fast"]) =>
        flag === null ? entry : { command: entry.command, timeout: kept }
      const given = taken.checks[check]
      const entry = asRun(given)
      const old = Result.isSuccess(earlier) ? earlier.success.checks[check] : undefined
      if (
        flag !== null &&
        !Duration.equals(given.timeout, kept) &&
        (old === undefined || !Duration.equals(old.timeout, given.timeout))
      ) {
        yield* logs.write(
          ticketLine(
            Tag.setup,
          )`${id}'s merge changed ${settingsFile} on ${base}: checks.${check}'s time limit ${formatDuration(given.timeout)} is not taken, as ${flag} gave ${formatDuration(kept)}`,
        )
      }
      if ((old !== undefined && sameCheck(asRun(old), entry)) || sameCheck(had[check], entry)) {
        continue
      }
      runs[check] = entry
      const limit = `${formatDuration(entry.timeout)}${flag === null ? "" : ` (${flag})`}`
      yield* logs.write(
        ticketLine(
          Tag.setup,
        )`${id}'s merge changed ${settingsFile} on ${base}: checks.${check} is ${setupSaid(entry.command)}, time limit ${limit}, from now on`,
      )
    }
    if (runs.fast !== had.fast || runs.full !== had.full) yield* checks.take(runs)
    const own = taken.checks.own
    if (Result.isSuccess(earlier) && earlier.success.checks.own.command !== own.command) {
      yield* logs.write(
        ticketLine(
          Tag.setup,
        )`${id}'s merge changed ${settingsFile} on ${base}: checks.own is ${setupSaid(own.command)} from now on`,
      )
    }
    // The workers started or resumed from now on are told the check to run, and kept to the merge
    // check's time limit, as the run has them.
    yield* (yield* AgentHost).takeChecks({ own, ...runs })
    if (!sameRequires(taken.requires, yield* setUps.requires)) {
      yield* setUps.takeRequires(taken.requires)
      yield* (yield* AgentHost).takeRequires(taken.requires.map((r) => r.name))
      yield* logs.write(
        ticketLine(
          Tag.requires,
        )`${id}'s merge changed the requirements in ${settingsFile} on ${base}: they are checked before the next ticket starts`,
      )
    }
    const setup = taken.checks.setup
    const same =
      setup.command === was.command &&
      setup.files.length === was.files.length &&
      setup.files.every((file, i) => file === was.files[i])
    if (same) return
    yield* setUps.take({ command: setup.command, files: setup.files })
    yield* logs.write(
      ticketLine(
        Tag.setup,
      )`${id}'s merge changed ${settingsFile} on ${base}: the setup is ${setupSaid(setup.command)} from now on`,
    )
  })
