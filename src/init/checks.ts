// tutti init's Checks step (§ 8.3): the scout (§ 6.3) looks for the
// suites the project has, which the form runs under a spinner and Esc skips; then one of four
// choices, the one that fits what it found selected:
//
//   use them as they are   the suites found, in two checklists: check-fast's and check-full's
//   create from scratch    runners that check nothing yet, and a ticket to set the tests up with
//                          the create-check-suite skill
//   manual                 one command, the one check-fast.sh runs
//   not yet                the checks left for later, as --no-checks leaves them: a runner that
//                          is missing written checking nothing, one there kept, no ticket filed
//
// It also asks the setup command (offered for the lockfiles at the repository's top), the ticket
// prefix, the verifier, a Claude Code subagent that checks each ticket's change in a fresh
// context, and the test writer, one that writes each ticket's tests from its criteria before the
// worker writes the code. Once the form is answered init writes the runners, and this part the
// rest: the skill where test work needs it, the verifier and the test writer and the worker
// prompt's sections that run them, and the test-work tickets, labelled tutti-tests.
import { join } from "node:path"
import { Duration, Effect, FileSystem, Option } from "effect"
import { writeFileAtomic } from "../core/atomicFile.ts"
import type { OrganError, Organs } from "../organs/Organs.ts"
import { type Scouting, type Suite as ScoutSuite, scoutChecks } from "../organs/scout.ts"
import {
  checkScript,
  fastRunner,
  fastScript,
  fullRunner,
  fullScript,
  runnerCommands,
  runsCheckScript,
  runsNothing,
  runsRunner,
  type Suite,
  withoutRunners,
} from "../project/runners.ts"
import {
  skillDir,
  skillPath,
  skillText,
  suitesIntro,
  testsSection,
  testWriterPath,
  usesTestWriter,
  usesVerifier,
  verifierPath,
  verifierSection,
} from "../project/templateFiles.ts"
import testWriterTemplate from "../project/templates/test-writer.md" with { type: "text" }
import verifierTemplate from "../project/templates/verifier.md" with { type: "text" }
import { verifyHeading } from "../project/templateVersions.ts"
import { soloLabel, testWorkLabel } from "../run/solo.ts"
import { Beads, beadsWhy, type TicketId } from "../services/Beads.ts"
import { dollars, type Total } from "../services/OrganCost.ts"
import { sanitizeLine } from "../text/sanitize.ts"
import { type Step, step } from "./steps.ts"
import type { Consent } from "./workers.ts"

// --- The questions ---

/** The Checks step's four choices. */
export type ChecksKind = "found" | "scratch" | "manual" | "later"

/** Each choice as the form offers it, in order. */
export const checksOptions: ReadonlyArray<{ readonly kind: ChecksKind; readonly label: string }> = [
  { kind: "found", label: "Use them as they are" },
  { kind: "scratch", label: "Create from scratch with the create-check-suite skill" },
  { kind: "manual", label: "Manual" },
  { kind: "later", label: "Not yet: leave them empty" },
]

/** Whether a copy of the create-check-suite skill is in the project, and how it compares. */
export type SkillState = "missing" | "same" | "differs"

/** The ticket prefix, as the Checks step asks it. */
export interface PrefixQuestion {
  /** The prefix Beads has, or bd init would give a new one: the folder's name. */
  readonly current: string
  /** Beads isn't set up yet: bd init takes the prefix. */
  readonly isNew: boolean
  /** How many tickets a new prefix renames. */
  readonly tickets: number
  /** A ticket's ID, to show renamed; null with none. */
  readonly example: string | null
  /** Why the tickets can't be renamed now; null when they can. */
  readonly refusal: string | null
}

/** What the Checks step asks, each question null (or false) where a flag answered it or it isn't asked. */
export interface ChecksQuestions {
  /**
   * The choice of checks, after the scout; null where --check-fast, --check-full or --no-checks
   * gives them.
   */
  readonly checks: {
    /** The scout's search, which the form runs, Esc interrupting it: what it found, or why not. */
    readonly scout: Effect.Effect<Scouting, string>
    /** The project has scripts/check.sh, whose suite the checklists start with. */
    readonly checkScript: boolean
    /** Manual's command as it is now, which the form prefills. */
    readonly command: string
    /** Manual's command left empty keeps the runner there, rather than writing one checking nothing. */
    readonly keepsRunner: boolean
    /** The runners there, their scripts; null where one is missing. */
    readonly runners: { readonly fast: string | null; readonly full: string | null }
    readonly skill: SkillState
  } | null
  /** The setup command, offered for the lockfiles found, where the settings have none. */
  readonly setup: { readonly offer: string; readonly lockfiles: ReadonlyArray<string> } | null
  readonly prefix: PrefixQuestion | null
  /** Whether to write the verifier. Offered as yes. */
  readonly verifier: boolean
  /** Whether to write the test writer. Offered as yes. */
  readonly testWriter: boolean
}

/** The choice of checks made. */
export type ChecksChoice =
  | {
      readonly kind: "found"
      /** check-fast.sh's suites, and check-full.sh's own, after check-fast.sh. */
      readonly fast: ReadonlyArray<Suite>
      readonly full: ReadonlyArray<Suite>
      /** Also file tickets for the untested areas. */
      readonly fileUntested: boolean
    }
  | { readonly kind: "scratch" }
  | { readonly kind: "manual"; readonly command: string }
  /** The checks left for later (--no-checks): no runner replaced, no test work filed. */
  | { readonly kind: "later" }

/** The Checks step's answers: one for each question asked. */
export interface ChecksAnswers {
  readonly checks?: ChecksChoice
  /** What the scout found the project built with, which the verifier is told. */
  readonly stack?: ReadonlyArray<string>
  /** Replace a runner, or the skill's copy, there that differs from what the choice writes. */
  readonly replaceFast?: boolean
  readonly replaceFull?: boolean
  readonly replaceSkill?: boolean
  /** The setup command; "" for none. */
  readonly setup?: string
  /** The ticket prefix: a new one, its rename confirmed. */
  readonly prefix?: string
  readonly verifier?: boolean
  readonly testWriter?: boolean
}

/** Whether the Checks step asks anything. */
export const asksChecks = (questions: ChecksQuestions): boolean =>
  questions.checks !== null ||
  questions.setup !== null ||
  questions.prefix !== null ||
  questions.verifier ||
  questions.testWriter

// --- The scout's outcome ---

/** Why the scout found nothing, as the choice's description says it. */
export const scoutWhy = (error: OrganError): string => {
  switch (error._tag) {
    case "OrganFailed":
      return `the scout failed: ${error.reason}`
    case "OrganRefused":
      return `the scout declined: ${error.reason}`
    case "OrganTimedOut":
      return `the scout ran past its ${Duration.format(error.timeLimit)}`
    case "OrganSkipped":
      return "the scout was skipped while the usage limit holds"
  }
}

/** The scout's search in the repository at `repo`: what it found, or why it found nothing. */
export const scoutSearch = (repo: string): Effect.Effect<Scouting, string, Organs> =>
  Effect.mapError(scoutChecks(repo), scoutWhy)

/**
 * The summary's step for what the scout's calls cost, from their total in OrganCost: init keeps no
 * log for their ORGAN lines. A call whose result wasn't a success is to watch. None where the scout
 * made no call.
 */
export const scoutCostSteps = (total: Total): ReadonlyArray<Step> => {
  if (total.calls === 0) return []
  const known = total.calls - total.unknown
  const unknown = `${total.unknown} ${total.unknown === 1 ? "call" : "calls"} of unknown cost`
  const detail =
    known === 0
      ? "cost unknown"
      : `cost ${dollars(total.costUsd)}${total.unknown === 0 ? "" : `, and ${unknown}`}`
  return [step(total.failed > 0 ? "caution" : "done", "scout", detail)]
}

/** Why there are no suites when Esc skipped the scout. */
export const scoutSkipped = "the search was skipped with Esc"

/** The scout's search, as it ended: what it found, or why it found nothing. */
export type ScoutResult = { readonly found: Scouting } | { readonly failed: string }

/** What the scout found, as the form shows it. */
export interface Scouted {
  /** The choice the form starts on, and why. */
  readonly picked: ChecksKind
  readonly why: string
  /** The suites the checklists offer. */
  readonly suites: ReadonlyArray<ScoutSuite>
  /** The suites ticked at first: in check-fast's checklist, those the scout calls fast. */
  readonly fast: ReadonlyArray<number>
  /** check-full's checklist: the other suites, which are all it offers. */
  readonly full: ReadonlyArray<number>
  /** Those of them ticked at first: all but the build steps found only in CI. */
  readonly fullTicked: ReadonlyArray<number>
  /** What the project is built with. */
  readonly stack: ReadonlyArray<string>
}

const capitalize = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Where CI is defined: a suite found there is a build step found only in CI, if a build. */
const ciPaths = [
  /^\.github\/workflows\//,
  /^\.gitlab-ci\.ya?ml/,
  /^\.circleci\//,
  /^\.buildkite\//,
  /^Jenkinsfile/,
  /^azure-pipelines\.ya?ml/,
  /^bitbucket-pipelines\.ya?ml/,
]

/**
 * Whether a suite is a build or packaging step found only in CI, which CI runs already: the scout
 * says so, or it is a build found in a CI file.
 */
export const ciBuild = (suite: ScoutSuite): boolean =>
  suite.ci_build ||
  (suite.kind === "build" && ciPaths.some((path) => path.test(suite.found_in.replace(/^\.\//, ""))))

/**
 * The scout's suites as the checklists offer them: without those that run a runner, which would
 * run itself, and, where the project has scripts/check.sh, with the suite running it first, as a
 * fast suite. A scout that left it out has it added, taking turns: nobody said it can run twice.
 * A full suite running it that covers the fast ones (TUTTI_SLOW=1 scripts/check.sh) isn't that
 * suite: it stays a full one.
 */
export const offeredSuites = (
  suites: ReadonlyArray<ScoutSuite>,
  hasCheckScript: boolean,
): ReadonlyArray<ScoutSuite> => {
  const offered = suites.filter((suite) => !runsRunner(suite.command))
  if (!hasCheckScript) return offered
  const at = offered.findIndex((suite) => runsCheckScript(suite.command) && !suite.covers_fast)
  const check: ScoutSuite =
    at < 0
      ? {
          name: "check",
          kind: "other",
          command: checkScript,
          targeted: "",
          found_in: `${checkScript}:1`,
          tier: "fast",
          covers_fast: false,
          ci_build: false,
          cost: "",
          parallel_safe: false,
          needs: [],
        }
      : { ...(offered[at] as ScoutSuite), tier: "fast" }
  return [check, ...offered.filter((_, index) => index !== at)]
}

/**
 * The scout's outcome settled: the choice that fits it (the suites found, from scratch where it
 * found none, manual where it failed or was skipped), with why, the checklists and the stack.
 */
export const settleScout = (result: ScoutResult, hasCheckScript: boolean): Scouted => {
  if ("failed" in result) {
    return {
      picked: "manual",
      why: `${capitalize(sanitizeLine(result.failed))}.`,
      suites: [],
      fast: [],
      full: [],
      fullTicked: [],
      stack: [],
    }
  }
  const { found } = result
  const suites = offeredSuites(found.suites, hasCheckScript)
  // The scout's words, from files the repository holds.
  const note = found.note === "" ? "" : ` ${sanitizeLine(found.note)}`
  const stack = found.stack.map(sanitizeLine)
  if (suites.length === 0) {
    return {
      picked: "scratch",
      why: `The scout found no suites.${note}`,
      suites,
      fast: [],
      full: [],
      fullTicked: [],
      stack,
    }
  }
  const indexes = suites.map((_, index) => index)
  // A build found only in CI is a full suite, whatever the scout's tier, and starts unticked.
  const fast = indexes.filter((index) => {
    const suite = suites[index]
    return suite !== undefined && suite.tier === "fast" && !ciBuild(suite)
  })
  const full = indexes.filter((index) => !fast.includes(index))
  return {
    picked: "found",
    why: `The scout found ${plural(suites.length, "suite", "suites")}.${note}`,
    suites,
    fast,
    full,
    fullTicked: full.filter((index) => {
      const suite = suites[index]
      return suite !== undefined && !ciBuild(suite)
    }),
    stack,
  }
}

/** A suite as a checklist shows it: its command, its name, where it was found and what it needs. */
export const suiteLabel = (suite: ScoutSuite): string => {
  const about = [
    ...[suite.name, suite.found_in].filter((part) => part !== ""),
    ...(suite.needs.length === 0 ? [] : [`needs ${suite.needs.join(", ")}`]),
    // In a runner, between lock and unlock.
    ...(suite.parallel_safe ? [] : ["takes turns"]),
    ...(suite.covers_fast ? ["runs all check-fast does"] : []),
    ...(ciBuild(suite)
      ? [`CI only${suite.cost === "" ? ", which runs it already" : `: ${suite.cost}`}`]
      : []),
    ...(!ciBuild(suite) && suite.cost !== "" ? [suite.cost] : []),
  ]
  return sanitizeLine(`${suite.command}  · ${about.join(" · ")}`)
}

/** A suite the scout found as a runner's line. */
export const runnerSuite = (suite: ScoutSuite): Suite => ({
  name: suite.name,
  command: suite.command,
  targeted: suite.targeted,
  foundIn: suite.found_in,
  serial: !suite.parallel_safe,
  ...(suite.covers_fast ? { coversFast: true } : {}),
})

/**
 * The choice "use them as they are" with the suites ticked in each checklist: a suite ticked in
 * both runs in check-fast.sh only, which check-full.sh runs first. Where a suite check-full.sh runs
 * covers the fast ones instead, a suite ticked for check-fast that the scout didn't call fast runs
 * in check-full.sh too, as nothing else there runs it.
 */
export const chooseFound = (
  scouted: Scouted,
  fast: ReadonlyArray<number>,
  full: ReadonlyArray<number>,
  fileUntested: boolean,
): ChecksChoice => {
  const pick = (indexes: ReadonlyArray<number>) =>
    indexes.flatMap((index) => {
      const suite = scouted.suites[index]
      return suite === undefined ? [] : [runnerSuite(suite)]
    })
  const covering = full.some((index) => scouted.suites[index]?.covers_fast === true)
  // A covering suite runs instead of check-fast.sh, and covers only the suites the scout calls
  // fast: one ticked for check-fast that it doesn't cover still runs in check-full.
  const own = covering
    ? scouted.suites
        .map((_, index) => index)
        .filter(
          (index) =>
            (full.includes(index) && !fast.includes(index)) ||
            (fast.includes(index) && !scouted.fast.includes(index)),
        )
    : full.filter((index) => !fast.includes(index))
  return { kind: "found", fast: pick(fast), full: pick(own), fileUntested }
}

/**
 * The runners a choice writes, or null for manual, whose command init writes over the one there,
 * and for the checks left for later, which keep the runners there:
 * check-full.sh as it is beside `keptFast`, the check-fast.sh there that init keeps, where it keeps
 * one.
 */
export const choiceScripts = (
  choice: ChecksChoice,
  keptFast: string | null = null,
): { readonly fast: string; readonly full: string } | null => {
  if (choice.kind === "manual" || choice.kind === "later") return null
  const fast = fastScript(choice.kind === "found" ? choice.fast : [])
  const full = choice.kind === "found" ? choice.full : []
  return { fast, full: fullScript(full, runsNothing(keptFast ?? fast)) }
}

/**
 * Whether each runner there differs from what `choice` writes, for the form to ask whether to keep
 * it (the default) or replace it: check-full.sh's as it is beside check-fast.sh's, kept unless
 * `replaceFast`.
 */
export const runnersDiffer = (
  runners: { readonly fast: string | null; readonly full: string | null },
  choice: ChecksChoice,
  replaceFast = false,
): { readonly fast: boolean; readonly full: boolean } => {
  const planned = choiceScripts(choice)
  if (planned === null) return { fast: false, full: false }
  const fast = runners.fast !== null && runners.fast !== planned.fast
  const scripts = fast && !replaceFast ? choiceScripts(choice, runners.fast) : planned
  return { fast, full: runners.full !== null && runners.full !== scripts?.full }
}

/** What a runner's script runs, for the question whether to keep it. */
export const runsDescription = (script: string): string => {
  const commands = runnerCommands(script)
  return commands.length === 0 ? "It runs nothing." : `It runs:\n  ${commands.join("\n  ")}`
}

/** Whether a choice files test work, which needs the create-check-suite skill. */
export const filesTestWork = (choice: ChecksChoice | undefined): boolean =>
  choice?.kind === "scratch" || (choice?.kind === "found" && choice.fileUntested)

/** What the verifier question says, naming the stack the scout found. */
export const verifierDescription = (stack: ReadonlyArray<string>): string =>
  `A subagent that checks each ticket's change against the ticket in a fresh context, before the worker closes it${stack.length === 0 ? "" : `, knowing the project is built with ${stack.join(", ")}`}. Each ticket then costs a subagent's run too.`

/** What the test writer question says, naming the stack the scout found. */
export const testWriterDescription = (stack: ReadonlyArray<string>): string =>
  `A subagent that writes each ticket's tests from its acceptance criteria in a fresh context, before the worker writes the code, so that a misreading of the worker's is not in both${stack.length === 0 ? "" : `, knowing the project is built with ${stack.join(", ")}`}. Each ticket then costs a subagent's run too.`

// --- The setup command ---

/**
 * The lockfiles init offers a setup command for, each with the command installing what it pins:
 * a repository with two of one ecosystem's gets the first's command.
 */
export const setupLockfiles: ReadonlyArray<{
  readonly ecosystem: string
  readonly lockfile: string
  readonly command: string
}> = [
  { ecosystem: "js", lockfile: "package-lock.json", command: "npm ci" },
  { ecosystem: "js", lockfile: "pnpm-lock.yaml", command: "pnpm install --frozen-lockfile" },
  { ecosystem: "js", lockfile: "yarn.lock", command: "yarn install --frozen-lockfile" },
  { ecosystem: "js", lockfile: "bun.lock", command: "bun install --frozen-lockfile" },
  { ecosystem: "python", lockfile: "uv.lock", command: "uv sync" },
  { ecosystem: "python", lockfile: "poetry.lock", command: "poetry install" },
  { ecosystem: "ruby", lockfile: "Gemfile.lock", command: "bundle install" },
]

/**
 * The setup command init offers for the lockfiles at the repository's top, one per ecosystem
 * joined with &&, and the lockfiles it is for: "" and none without a lockfile.
 */
export const findSetup = (repo: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const commands: Array<string> = []
    const lockfiles: Array<string> = []
    const done = new Set<string>()
    for (const each of setupLockfiles) {
      if (done.has(each.ecosystem)) continue
      if (!(yield* fs.exists(join(repo, each.lockfile)).pipe(Effect.orElseSucceed(() => false)))) {
        continue
      }
      done.add(each.ecosystem)
      commands.push(each.command)
      lockfiles.push(each.lockfile)
    }
    return { offer: commands.join(" && "), lockfiles }
  })

/**
 * The summary's step for the setup command: what the settings hold now (`command`), held before
 * (`was`), and what init found to offer; none with nothing to say.
 */
export const setupSteps = (setup: {
  readonly command: string | null
  readonly was: string | null
  readonly offer: string
  readonly lockfiles: ReadonlyArray<string>
  readonly unasked: boolean
}): ReadonlyArray<Step> => {
  const label = "setup"
  const when = "runs before check-fast on a ticket whose rebase changes a dependency file"
  const found = `found ${setup.lockfiles.join(", ")}`
  if (setup.command !== null && setup.command === setup.was) {
    return [step("kept", label, `'${setup.command}' ${when} (--setup replaces it)`)]
  }
  if (setup.command !== null) return [step("done", label, `'${setup.command}' ${when}`)]
  if (setup.was !== null) {
    return [step("done", label, `removed '${setup.was}': no setup command runs`)]
  }
  if (setup.offer === "") return []
  if (setup.unasked) {
    return [
      step(
        "caution",
        label,
        `not asked (no terminal): ${found}, and a ticket rebased over a dependency change is checked against the dependencies installed before it; --setup '${setup.offer}' sets the command that installs them`,
      ),
    ]
  }
  return [
    step(
      "kept",
      label,
      `${found}; no setup command: a ticket rebased over a dependency change is checked against the dependencies installed before it (--setup sets one)`,
    ),
  ]
}

// --- The create-check-suite skill ---

/** Whether the project has a copy of the skill, and whether it differs from tutti's. */
export const skillState = (repo: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const there = yield* fs.readFileString(join(repo, skillPath)).pipe(Effect.option)
    if (Option.isSome(there)) return there.value === skillText ? "same" : "differs"
    return (yield* fs.exists(join(repo, skillDir)).pipe(Effect.orElseSucceed(() => false)))
      ? "differs"
      : "missing"
  }) satisfies Effect.Effect<SkillState, never, FileSystem.FileSystem>

/**
 * Writes the skill where `choice` files test work: a copy that is the same is kept, and one that
 * differs too, unless `replace`. Its step; none where no test work is filed.
 */
export const applySkill = (repo: string, choice: ChecksChoice | undefined, replace: boolean) =>
  Effect.gen(function* () {
    if (!filesTestWork(choice)) return []
    const fs = yield* FileSystem.FileSystem
    const label = "skill"
    const state = yield* skillState(repo)
    if (state === "same") return [step("kept", label, `${skillDir}/ is there; left as it is`)]
    if (state === "differs" && !replace) {
      return [
        step(
          "caution",
          label,
          `${skillDir}/ differs from tutti's; kept (remove it and run tutti init again for tutti's)`,
        ),
      ]
    }
    yield* fs.makeDirectory(join(repo, skillDir), { recursive: true })
    yield* writeFileAtomic(join(repo, skillPath), skillText)
    return [
      step(
        "done",
        label,
        `${state === "missing" ? "wrote" : "replaced"} ${skillDir}/, for the tickets that set up the project's tests`,
        [`${skillDir}/`],
      ),
    ]
  })

/** The features map the skill writes, in the main test folder or at the repository's top. */
export const featuresMap = "FEATURES.md"

/** The folders the skill writes the features map in, in the order it names them, then the top. */
const featuresMapFolders = ["tests", "test", "e2e", ""]

/**
 * Where the project's features map is (`there`), or will be: the first of the skill's folders that
 * has it, else the first that exists (test/FEATURES.md), else its bare name, which matches it in
 * any folder as a shared file (`queue.shared_files`).
 */
export const findFeaturesMap = (repo: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const exists = (path: string) =>
      fs.exists(join(repo, path)).pipe(Effect.orElseSucceed(() => false))
    for (const folder of featuresMapFolders) {
      const path = folder === "" ? featuresMap : `${folder}/${featuresMap}`
      if (yield* exists(path)) return { path, there: true }
    }
    for (const folder of featuresMapFolders) {
      if (folder !== "" && (yield* exists(folder))) {
        return { path: `${folder}/${featuresMap}`, there: false }
      }
    }
    return { path: featuresMap, there: false }
  }) satisfies Effect.Effect<
    { readonly path: string; readonly there: boolean },
    never,
    FileSystem.FileSystem
  >

// --- The verifier ---

/** `text` as Markdown code on one line: in double backticks where it has a backtick. */
const codeSpan = (text: string): string => {
  const line = sanitizeLine(text).trim().split(/\s+/).join(" ")
  return line.includes("`") ? `\`\` ${line} \`\`` : `\`${line}\``
}

/**
 * The worker prompt's lines on how to run each suite on part of the project, a bullet a suite, for
 * the suites check-fast.sh runs (`fast`) and those check-full.sh runs after it (`full`): the command
 * the scout gave for part of the project, or else the whole suite, the slower ones where the change
 * touches what they cover. A suite that takes turns is left to the merge check, which takes turns on
 * it with the other worktrees' checks. "" with no suites: the template's lines then say where the
 * suites are.
 */
export const suiteLines = (fast: ReadonlyArray<Suite>, full: ReadonlyArray<Suite>): string => {
  const quick = withoutRunners(fast).kept
  const slow = withoutRunners(full).kept
  const bullets = [...quick, ...slow].map((suite, index) => {
    const slower = index >= quick.length
    const label = sanitizeLine(suite.name).trim().split(/\s+/).join(" ")
    const command = codeSpan(suite.command)
    const name = `${label === "" ? command : label}${slower ? " (slower)" : ""}`
    const whole = label === "" ? "whole" : `${command}, whole`
    const targeted = suite.targeted?.trim() ?? ""
    if (suite.serial) {
      return `  - ${name}: leave it to the merge check; two copies at once, in two worktrees, collide\n`
    }
    if (targeted !== "") return `  - ${name}: ${codeSpan(targeted)}\n`
    return slower
      ? `  - ${name}: ${whole}, where the change touches what it covers\n`
      : `  - ${name}: ${whole}, as it doesn't run on part of the project\n`
  })
  return bullets.length === 0 ? "" : suitesIntro + bullets.join("")
}

/** The verifier's and test writer's templates' words saying check-full.sh runs check-fast.sh first. */
const fastFirst = "`{{fastRunner}}`, then:"

/**
 * `template`, the verifier's or the test writer's, for a project built with `stack`, whose runners
 * run `fast` and, after check-fast.sh, `full`; or, where `fullAlone` (check-full.sh doesn't run
 * check-fast.sh, as one of its suites runs all it does), `full` alone.
 */
const subagentText = (
  template: string,
  stack: ReadonlyArray<string>,
  fast: ReadonlyArray<string>,
  full: ReadonlyArray<string>,
  fullAlone: boolean,
): string => {
  const list = (items: ReadonlyArray<string>, indent: string, none: string) =>
    items.length === 0 ? `${indent}- ${none}` : items.map((item) => `${indent}- ${item}`).join("\n")
  const code = (items: ReadonlyArray<string>) => items.map((item) => `\`${item}\``)
  const stackLines = list(
    stack,
    "",
    "tutti init's scout didn't describe the stack: read the manifests (go.mod, package.json,\n  pyproject.toml and the like) to learn it.",
  )
  // Functions, not strings, as replacements: a string's $$, $&, $` and $' are patterns, and the
  // commands are the project's own shell.
  return template
    .replace(fastFirst, () => (fullAlone ? "these, each test once:" : fastFirst))
    .replace("{{stack}}", () => stackLines)
    .replace("{{fast}}", () => list(code(fast), "  ", "nothing yet."))
    .replace("{{full}}", () => list(code(full), "  ", "nothing more."))
    .replaceAll("{{fastRunner}}", fastRunner)
    .replaceAll("{{fullRunner}}", fullRunner)
}

/** The verifier for a project built with `stack`, whose runners run `fast` and `full` (subagentText). */
export const verifierText = (
  stack: ReadonlyArray<string>,
  fast: ReadonlyArray<string>,
  full: ReadonlyArray<string>,
  fullAlone = false,
): string => subagentText(verifierTemplate, stack, fast, full, fullAlone)

/** The test writer for a project built with `stack`, whose runners run `fast` and `full`. */
export const testWriterText = (
  stack: ReadonlyArray<string>,
  fast: ReadonlyArray<string>,
  full: ReadonlyArray<string>,
  fullAlone = false,
): string => subagentText(testWriterTemplate, stack, fast, full, fullAlone)

/**
 * The commands of the runner at `path` in `repo`, for the verifier: check-full's own, after
 * check-fast; and whether it runs another runner (check-full.sh, check-fast.sh first).
 */
const runnerSuites = (repo: string, path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const script = yield* fs.readFileString(join(repo, path)).pipe(Effect.option)
    if (Option.isNone(script)) return { commands: [], runsRunner: false }
    const commands = runnerCommands(script.value).filter((command) => command !== "exit 0")
    return {
      commands: commands.filter((command) => !runsRunner(command)),
      runsRunner: commands.some(runsRunner),
    }
  })

/**
 * `fill`'s subagent, the verifier or the test writer, for the project at `repo` built with `stack`:
 * its runners' commands as they are.
 */
const subagentFor = (repo: string, stack: ReadonlyArray<string>, fill: typeof verifierText) =>
  Effect.gen(function* () {
    const fast = yield* runnerSuites(repo, fastRunner)
    const full = yield* runnerSuites(repo, fullRunner)
    // A check-full.sh with suites that doesn't run check-fast.sh runs every check itself.
    const alone = full.commands.length > 0 && !full.runsRunner
    return fill(stack, fast.commands, full.commands, alone)
  })

/** The verifier init writes now for the project at `repo` built with `stack`. */
export const verifierFor = (repo: string, stack: ReadonlyArray<string>) =>
  subagentFor(repo, stack, verifierText)

/** The test writer as init would write it now for the project at `repo` built with `stack`. */
export const testWriterFor = (repo: string, stack: ReadonlyArray<string>) =>
  subagentFor(repo, stack, testWriterText)

/**
 * Writes the verifier where `consent` adds it, keeping one there, and appends the section that runs
 * it to the worker prompt at `promptPath` where it lacks one. It runs once the prompt and the
 * runners are written. Its step; none where the verifier is neither chosen nor asked about.
 */
export const applyVerifier = (
  repo: string,
  promptPath: string,
  consent: Consent,
  stack: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const label = "verifier"
    if (consent === "unasked") {
      return [
        step(
          "kept",
          label,
          `not asked (no terminal): --verifier writes ${verifierPath}, a subagent that checks each ticket's change in a fresh context`,
        ),
      ]
    }
    if (!consent) return []
    const did: Array<string> = []
    const commit: Array<string> = []
    const file = join(repo, verifierPath)
    if (yield* fs.exists(file)) {
      did.push(`${verifierPath} is there; left as it is`)
    } else {
      const text = yield* verifierFor(repo, stack)
      yield* fs.makeDirectory(join(file, ".."), { recursive: true })
      yield* writeFileAtomic(file, text)
      did.push(`wrote ${verifierPath}`)
      commit.push(verifierPath)
    }
    const prompt = join(repo, promptPath)
    const text = yield* fs.readFileString(prompt)
    const runs = usesVerifier(text)
    if (runs) {
      did.push("the worker prompt runs it already")
    } else {
      yield* writeFileAtomic(
        prompt,
        `${text === "" || text.endsWith("\n") ? text : `${text}\n`}${verifierSection}`,
      )
      did.push("the worker prompt has workers run it before they close a ticket")
      commit.push(promptPath)
    }
    return [step(commit.length === 0 ? "kept" : "done", label, did.join("; "), commit)]
  })

/**
 * `prompt`, a worker prompt, with the Tests section: before its Verify section where it has one,
 * else at its end.
 */
export const withTestsSection = (prompt: string): string => {
  const verify = `\n## ${verifyHeading}\n`
  const at = prompt.indexOf(verify)
  if (at >= 0) return `${prompt.slice(0, at)}${testsSection}${prompt.slice(at)}`
  return `${prompt === "" || prompt.endsWith("\n") ? prompt : `${prompt}\n`}${testsSection}`
}

/**
 * Writes the test writer where `consent` adds it, keeping one there, and puts the Tests section,
 * which has workers call it, in the worker prompt at `promptPath` where it lacks one: before Verify.
 * It runs once the prompt, the runners and the verifier are written. Its step; none where the test
 * writer is neither chosen nor asked about.
 */
export const applyTestWriter = (
  repo: string,
  promptPath: string,
  consent: Consent,
  stack: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const label = "test writer"
    if (consent === "unasked") {
      return [
        step(
          "kept",
          label,
          `not asked (no terminal): --test-writer writes ${testWriterPath}, a subagent that writes each ticket's tests from its criteria before the worker writes the code`,
        ),
      ]
    }
    if (!consent) return []
    const did: Array<string> = []
    const commit: Array<string> = []
    const file = join(repo, testWriterPath)
    if (yield* fs.exists(file)) {
      did.push(`${testWriterPath} is there; left as it is`)
    } else {
      const text = yield* testWriterFor(repo, stack)
      yield* fs.makeDirectory(join(file, ".."), { recursive: true })
      yield* writeFileAtomic(file, text)
      did.push(`wrote ${testWriterPath}`)
      commit.push(testWriterPath)
    }
    const prompt = join(repo, promptPath)
    const text = yield* fs.readFileString(prompt)
    if (usesTestWriter(text)) {
      did.push("the worker prompt calls it already")
    } else {
      yield* writeFileAtomic(prompt, withTestsSection(text))
      did.push(
        "the worker prompt has workers call it for a ticket's tests before they write the code",
      )
      commit.push(promptPath)
    }
    return [step(commit.length === 0 ? "kept" : "done", label, did.join("; "), commit)]
  })

// --- The test work ---

// Labels the tickets init files for the project's tests: init run again finds those still open.
export { testWorkLabel }

/** A ticket init files for the project's tests. */
export interface TestTicket {
  readonly title: string
  readonly description: string
  readonly acceptance: string
  readonly type: "epic" | "task"
  readonly priority: number
  readonly labels: ReadonlyArray<string>
  /** The index in the plan of its epic, which comes before it; null for none. */
  readonly parent: number | null
  /** The indexes of the tickets it waits for, which come before it. */
  readonly blockedBy: ReadonlyArray<number>
}

export const testsEpicTitle = "The project's tests"
export const setUpTestsTitle = "Set up the test harness and a first suite"
export const mapUntestedTitle = "Map the untested areas"

/** The title of the ticket that gets the runners passing on `base`. */
export const passRunnersTitle = (base: string): string =>
  `Make ${fastRunner} and ${fullRunner} pass on ${base}`

/**
 * What a runner on disk does once init has written the setup: checks nothing (no script, or one
 * running no command but `exit 0`), runs the suites the choice found as init writes them, or runs
 * checks of the project's own, such as a runner init kept or a check-full.sh that runs one.
 */
export type RunnerOnDisk = "nothing" | "suites" | "own"

/** What each runner on disk does once init has written the setup. */
export interface RunnersOnDisk {
  readonly fast: RunnerOnDisk
  readonly full: RunnerOnDisk
}

/** The runners as init writes them where none were there: from the suites found, or checking nothing. */
const runnersAsInitWrites = (choice: ChecksChoice | undefined): RunnersOnDisk =>
  choice?.kind === "found"
    ? { fast: "suites", full: "suites" }
    : { fast: "nothing", full: "nothing" }

/**
 * Reads what the runners in `repo` do, once init has written the setup: a runner it kept, the
 * project's own, checks something, and so does a check-full.sh that runs it.
 */
export const readRunners = (repo: string, choice: ChecksChoice | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const read = (path: string) =>
      fs.readFileString(join(repo, path)).pipe(
        Effect.option,
        Effect.map((there) => Option.getOrNull(there)),
      )
    const onDisk = (script: string | null, fromSuites: string | null): RunnerOnDisk =>
      script === null || runsNothing(script) ? "nothing" : script === fromSuites ? "suites" : "own"
    const fastText = yield* read(fastRunner)
    const fullText = yield* read(fullRunner)
    const fast = onDisk(fastText, choice?.kind === "found" ? fastScript(choice.fast) : null)
    const full = onDisk(
      fullText,
      choice?.kind === "found" ? fullScript(choice.full, fast === "nothing") : null,
    )
    return { fast, full } satisfies RunnersOnDisk
  })

/**
 * Says what the runners on disk do: those init wrote from the suites found, those checking
 * nothing, and those running the project's own checks; ending with `unchecked` where
 * check-fast.sh checks nothing, as nothing merged is checked then.
 */
const runnersAsWritten = (onDisk: RunnersOnDisk, unchecked: string): string => {
  const runners = (does: RunnerOnDisk) =>
    [
      ...(onDisk.fast === does ? [fastRunner] : []),
      ...(onDisk.full === does ? [fullRunner] : []),
    ].join(" and ")
  const own = runners("own")
  const says = [
    ...(runners("suites") === ""
      ? []
      : [`tutti init wrote ${runners("suites")} from the suites the project has`]),
    ...(runners("nothing") === ""
      ? []
      : [`tutti init wrote ${runners("nothing")} checking nothing (exit 0)`]),
    ...(own === ""
      ? []
      : [`${own} ${own.includes(" and ") ? "run" : "runs"} the checks the project had`]),
  ].join("; ")
  return onDisk.fast === "nothing" ? `${says}: ${unchecked}` : `${says}.`
}

/**
 * The work a choice files for the project's tests on `base`, an epic before its tickets: from
 * scratch, an epic and the solo P1 ticket that sets the tests up; with the suites found, the solo
 * P1 ticket that gets the runners passing, under an epic with the ticket mapping the untested areas
 * after it where those are filed. Manual files nothing, nor do the checks left for later. Every
 * ticket is labelled tutti-tests. The tickets say what the runners on disk do (readRunners), as
 * init writes them where none were there by default.
 */
export const testWork = (
  choice: ChecksChoice | undefined,
  base: string,
  onDisk: RunnersOnDisk = runnersAsInitWrites(choice),
): ReadonlyArray<TestTicket> => {
  const skill = `the create-check-suite skill (${skillPath})`
  const runners = `${fastRunner} and ${fullRunner}`
  const epic: TestTicket = {
    title: testsEpicTitle,
    type: "epic",
    priority: 2,
    labels: [testWorkLabel],
    parent: null,
    blockedBy: [],
    description: `The tests tutti's checks run: ${fastRunner} on every merge, ${fullRunner} once at the end of a run. tutti init filed it with the tickets that set them up; each untested area gets a P3 ticket here.`,
    acceptance: "",
  }
  if (choice?.kind === "scratch") {
    return [
      epic,
      {
        title: setUpTestsTitle,
        type: "task",
        priority: 1,
        labels: [testWorkLabel, soloLabel],
        parent: 0,
        blockedBy: [],
        description: `${runnersAsWritten(onDisk, "until this ticket is done, nothing merged is checked.")} It runs first and alone (tutti-tests, solo: a run starts it ahead of every other ticket, whatever their priority), so nothing merges meanwhile.\n\nUse ${skill}, every section:\n- set up a harness and smoke tests in the project's own frameworks, added to the runners;\n- get both runners passing on ${base};\n- map the features in FEATURES.md;\n- file one P3 ticket per untested area, under this ticket's epic.`,
        acceptance: `${runners} run the new suites and exit 0 on ${base}; FEATURES.md maps the features; each untested area has a P3 ticket under the epic.`,
      },
    ]
  }
  if (choice?.kind !== "found") return []
  const pass: TestTicket = {
    title: passRunnersTitle(base),
    type: "task",
    priority: 1,
    labels: [testWorkLabel, soloLabel],
    parent: null,
    blockedBy: [],
    description: `${runnersAsWritten(onDisk, "nothing merged is checked.")} Every merge runs ${fastRunner}, so it runs first and alone (tutti-tests, solo: a run starts it ahead of every other ticket, whatever their priority).\n\nRun ${fastRunner} and fix what fails; once it passes, run it twice more, to catch a test that passes only sometimes. Then run ${fullRunner} once, as a run does at its end, fixing what fails, and again only where a fix since touched what it runs. A failing test whose fix isn't trivial and plainly right is skipped with its framework's own skip, naming in the skip's reason a bug ticket filed for it. Record how long each runner takes in this ticket's notes.`,
    acceptance: `${fastRunner} exits 0 on ${base} three times running, and ${fullRunner} once; how long each takes is in the notes.`,
  }
  if (!choice.fileUntested) return [pass]
  return [
    epic,
    { ...pass, parent: 0 },
    {
      title: mapUntestedTitle,
      type: "task",
      priority: 2,
      labels: [testWorkLabel],
      parent: 0,
      blockedBy: [1],
      description: `Use ${skill} to map the project's features and what has no test: read the repository (section 1), write FEATURES.md (section 5) and file one P3 ticket per untested area under this ticket's epic (section 6). It waits for "${pass.title}", so the map starts from runners that pass.`,
      acceptance:
        "FEATURES.md maps the features, with the suites and how long each runner takes; each untested area has a P3 ticket under the epic.",
    },
  ]
}

/**
 * Files the test work `choice` calls for on `base` with bd, saying what the runners in `repo` do
 * once init has written them: a step for each ticket, filed or found from an earlier init
 * (labelled tutti-tests, with the same title) and not filed again. One found open is never filed
 * again; one found closed only where this init wrote or replaced a runner (`runnersWritten`), as
 * runners it left alone are those the closed ticket saw to. A ticket that can't be filed is a step
 * saying why, naming those after it: the files init wrote stand, and `again` (init, or tutti
 * checks) run again files what is missing.
 */
export const fileTestWork = (
  repo: string,
  choice: ChecksChoice | undefined,
  base: string,
  runnersWritten: boolean,
  again = "tutti init",
) =>
  Effect.gen(function* () {
    const plan = testWork(choice, base, yield* readRunners(repo, choice))
    if (plan.length === 0) return []
    const beads = yield* Beads
    const label = "ticket"
    const notFiled = (from: number, why: string) =>
      step(
        "caution",
        label,
        `not filed: ${plan
          .slice(from)
          .map((ticket) => `"${ticket.title}"`)
          .join(", ")} (${why}); run ${again} again to file them`,
      )
    const filed = yield* Effect.result(beads.list({ labels: [testWorkLabel], all: true }))
    if (filed._tag === "Failure") return [notFiled(0, beadsWhy(filed.failure))]
    const open = new Map<string, TicketId>()
    const closed = new Map<string, TicketId>()
    for (const issue of filed.success) {
      const by = issue.status === "closed" ? closed : open
      if (!by.has(issue.title)) by.set(issue.title, issue.id)
    }
    const steps: Array<Step> = []
    const ids: Array<TicketId> = []
    for (const [at, ticket] of plan.entries()) {
      const there = open.get(ticket.title)
      if (there !== undefined) {
        ids.push(there)
        steps.push(step("kept", label, `${there} is open: ${ticket.title}; not filed again`))
        continue
      }
      const done = runnersWritten ? undefined : closed.get(ticket.title)
      if (done !== undefined) {
        ids.push(done)
        steps.push(
          step(
            "kept",
            label,
            `${done} is closed: ${ticket.title}; init changed no runner, so not filed again`,
          ),
        )
        continue
      }
      const parent = ticket.parent === null ? undefined : ids[ticket.parent]
      const created = yield* Effect.result(
        beads.create({
          title: ticket.title,
          description: ticket.description,
          ...(ticket.acceptance === "" ? {} : { acceptance: ticket.acceptance }),
          type: ticket.type,
          priority: ticket.priority,
          labels: ticket.labels,
          // Its parent and blockers are tickets bd gave as it filed them, or bd list just did.
          checked: true,
          ...(parent === undefined ? {} : { parent }),
          ...(ticket.blockedBy.length === 0
            ? {}
            : { blockedBy: ticket.blockedBy.flatMap((index) => ids[index] ?? []) }),
        }),
      )
      if (created._tag === "Failure") return [...steps, notFiled(at, beadsWhy(created.failure))]
      const id = created.success.id
      ids.push(id)
      const kind = `${ticket.type === "epic" ? "epic" : `P${ticket.priority}`}${ticket.labels.includes(soloLabel) ? ", solo" : ""}`
      steps.push(step("done", label, `filed ${id} (${kind}): ${ticket.title}`))
    }
    return steps
  })
