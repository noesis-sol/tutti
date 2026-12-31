// The project's settings, `.tutti/settings.json` (§ 8.4): committed, so everyone running tutti on
// the project shares them. Every key has a default,
// so a missing file or section decodes to a whole value. Times are strings ("30m"), decoded to
// Durations.
import { join } from "node:path"
import { Schema } from "effect"
import {
  choice,
  choiceOrNull,
  NonNegativeDuration,
  PositiveDuration,
  readConfigFile,
  withDefault,
} from "./configFile.ts"

/** The settings file, relative to the project's top. */
export const settingsFile = join(".tutti", "settings.json")

/** Where the settings file of the project at `repo` is. */
export const settingsPath = (repo: string): string => join(repo, settingsFile)

/** The most workers a run may have at once. */
export const maxConcurrent = 16

/** The effort levels Claude Code takes. */
export const efforts = ["low", "medium", "high", "xhigh", "max"] as const

/**
 * The permission modes workers can be started in. Claude Code's others don't suit a worker, and
 * are refused saying why.
 */
export const permissionModes = ["auto", "default", "acceptEdits"] as const

const unsuitedModes = {
  bypassPermissions:
    "a worker in it would run every command unchecked, where auto has Claude Code's classifier check them",
  plan: "a worker in it only plans, and never changes a file",
}

/**
 * The dependency manifests and lockfiles whose change in a rebase has the setup command run, when
 * the settings name none.
 */
export const defaultSetupFiles = [
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "go.mod",
  "go.sum",
  "Cargo.toml",
  "Cargo.lock",
  "pyproject.toml",
  "poetry.lock",
  "uv.lock",
  "Pipfile",
  "Pipfile.lock",
  "requirements*.txt",
  "Gemfile",
  "Gemfile.lock",
  "composer.json",
  "composer.lock",
  "mix.exs",
  "mix.lock",
  "pubspec.yaml",
  "pubspec.lock",
]

const Effort = choiceOrNull(efforts)
const Text = Schema.NonEmptyString
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** What a blank command is told: a requirement's check, or a check's. */
const needsCheck = "needs a check: a command that exits 0 when it is met"

/**
 * A check's command: text with more than spaces in it, as `sh -c " "` runs nothing and exits 0,
 * passing every check.
 */
const Command = Schema.String.check(
  Schema.makeFilter((command: string) => /\S/u.test(command) || `${needsCheck}, or null for none`, {
    description: "a command, not blank",
    toJsonSchema: () => ({ pattern: "\\S" }),
  }),
)

/** A check's command, none by default, and how long it may run before it is stopped. */
const Check = (timeout: string) =>
  Schema.Struct({
    command: Schema.NullOr(Command).pipe(withDefault(null)),
    timeout: PositiveDuration.pipe(withDefault(timeout)),
  })

/** The operating systems a requirement can be limited to, as process.platform names them. */
export const requirePlatforms = ["darwin", "linux"] as const

/** What a requirement's name may be: it names its install's output file (requireLogName). */
const requireName = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/u

/**
 * The commands an install can't run: each asks for a password on a terminal, and an install runs
 * without one.
 */
const asksPerson = ["sudo", "su", "doas", "pkexec"]

/** What splits a command line into the commands it runs one after another, or piped. */
const shellBreaks = /&&|\|\||[;|&\n()]/u

/**
 * The command among asksPerson that one of the commands in the command line `install` starts with,
 * past the variables it sets and env, exec or command; undefined for none.
 */
export const personAsked = (install: string): string | undefined => {
  for (const part of install.split(shellBreaks)) {
    for (const word of part.trim().split(/\s+/u)) {
      if (word.includes("=") || word === "env" || word === "exec" || word === "command") continue
      if (asksPerson.includes(word)) return word
      break
    }
  }
  return undefined
}

/**
 * What is wrong with a requirement that a run couldn't check or install:
 * a name that couldn't name a file, a check that is blank, neither an
 * install nor a manual step or both, an install that runs sudo; true where nothing is.
 */
const requirementProblem = (r: {
  readonly name: string
  readonly check: string
  readonly install?: string
  readonly manual?: string
}): true | string => {
  const install = r.install ?? ""
  const manual = r.manual ?? ""
  if (!requireName.test(r.name)) {
    return `needs a name of letters, digits and . _ + -, such as "jq" (got ${JSON.stringify(r.name)})`
  }
  if (r.check.trim() === "") {
    return `${needsCheck}, such as "command -v ${r.name}"`
  }
  if (install.trim() === "" && manual.trim() === "") {
    return "needs an install (a command that meets it) or manual (what a person must do)"
  }
  if (install !== "" && manual !== "") {
    return "has both an install and manual: give the one that meets it"
  }
  const asks = personAsked(install)
  if (asks !== undefined) {
    return `install runs ${asks}, which asks for a password: an install runs without a terminal. Give it as manual instead, or install without ${asks} (got '${install}')`
  }
  return true
}

/**
 * One entry of the requires list: something the project's machine must have (a tool, a service
 * running, a permission), which no ticket installs. A run checks it as it starts, and `tutti init`
 * and `tutti requires` do too (src/run/requires.ts); where its check fails, its install runs and
 * the check again. One with manual instead is left to a person, who is told it.
 */
export const Requirement = Schema.Struct({
  /** Names it in the lines that say it is missing, and its install's output file. */
  name: Schema.String,
  /** A shell command, run in the main checkout, that exits 0 when it is met: "command -v jq". */
  check: Schema.String,
  /** A shell command that meets it, run without a terminal and without sudo: "brew install jq". */
  install: Schema.optionalKey(Schema.String),
  /** What a person must do instead: a GUI installer, a licence, a permission, a service to start. */
  manual: Schema.optionalKey(Schema.String),
  /** The operating systems it applies on; none: all of them. */
  platforms: Schema.optionalKey(Schema.Array(choice(requirePlatforms))),
}).check(
  Schema.makeFilter(requirementProblem, {
    description: "a name, a check, and an install or a manual step",
  }),
)

/** The requires list: each name once, as it names a file. */
const Requires = Schema.Array(Requirement).check(
  Schema.makeFilter(
    (list: ReadonlyArray<{ readonly name: string }>) => {
      const names = list.map((r) => r.name)
      const twice = names.find((name, i) => names.indexOf(name) !== i)
      return twice === undefined || `has two entries named ${JSON.stringify(twice)}`
    },
    { description: "each entry's name once" },
  ),
)

/** A single issue type, as `bd ready --exclude-type` takes: bd splits its list at commas. */
const IssueType = Schema.String.check(
  Schema.isPattern(/^[^,\s]+$/u, { expected: `an issue type such as "epic"` }),
)

/** A Linear team's key, which its issues' identifiers start with: NOE in NOE-12. */
const TeamKey = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9]+$/u, { expected: `a Linear team's key such as "NOE"` }),
).annotate({ description: `the Linear team's key, such as "NOE"` })

/**
 * The Linear sync (bd linear, tutti-qatu): a project's settings that hold this block turn it on, and
 * none turns it on otherwise, the user config included. Without it a run knows nothing of Linear.
 */
export const LinearSettings = Schema.Struct({
  /** The Linear team's key, such as NOE: required in the block. */
  team: TeamKey,
  /** How often a run pulls from Linear after the pull at its start; "0": only that one. */
  pull_every: NonNegativeDuration.pipe(withDefault("10m")),
}).annotate({
  description:
    "the Linear sync: present, it is on; removed, it is off. Linear's credentials come only from the environment",
})

export type LinearSettings = typeof LinearSettings.Type

/**
 * Claude Code's sandbox for the workers' commands (src/agent/sandbox.ts): a project's settings that
 * hold this block turn it on, `{}` with nothing more than a worker needs.
 */
export const SandboxBlock = Schema.Struct({
  /** Paths commands may write beside the worktree: absolute, from ~/, or from the main checkout. */
  allow_write: Schema.Array(Text).pipe(withDefault([])),
  /** Hosts commands may reach without the permission mode deciding: "registry.npmjs.org". */
  allowed_domains: Schema.Array(Text).pipe(withDefault([])),
  /** Commands that run outside the sandbox, as Bash permission rules name them: "docker *". */
  excluded_commands: Schema.Array(Text).pipe(withDefault([])),
})

export type SandboxBlock = typeof SandboxBlock.Type

export const Settings = Schema.Struct({
  $schema: Schema.optionalKey(Schema.String),
  version: Schema.Literal(1).pipe(withDefault(1)),
  /** How many tickets run at once, unless --concurrent says otherwise: 1 by default. */
  concurrent: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maxConcurrent })).pipe(
    withDefault(1),
  ),
  /**
   * Whether the run lowers the workers it allows while the machine's memory is pressed, and raises
   * them as the pressure passes (src/run/pressureCap.ts, § 5); false keeps them at concurrent.
   */
  pressure_cap: Schema.Boolean.pipe(withDefault(true)),
  /**
   * Whether runs keep the machine awake (§ 8.2): the project's default, which keep_awake in the user
   * config overrides for one person, and --overnight always keeps it awake.
   */
  keep_awake: Schema.Boolean.pipe(withDefault(true)),
  /**
   * Whether runs exclude the worktrees' folder from Time Machine's backups on macOS (§ 11,
   * src/run/worktreesRoot.ts); false leaves it as it is.
   */
  exclude_worktrees: Schema.Boolean.pipe(withDefault(true)),
  checks: Schema.Struct({
    /** The merge check, run on each finished ticket. */
    fast: Check("30m").pipe(withDefault({})),
    /** Every check, run once at the end of a run. */
    full: Check("60m").pipe(withDefault({})),
    /**
     * A worker's check of its own change, such as scripts/check-own.sh: its rules name it as the
     * check to run once, in place of the merge check, which tutti runs itself. tutti never runs it.
     */
    own: Schema.Struct({
      command: Schema.NullOr(Command).pipe(withDefault(null)),
    }).pipe(withDefault({})),
    /** Installs the dependencies in a worktree whose rebase changed one of `files` (globs). */
    setup: Schema.Struct({
      command: Schema.NullOr(Command).pipe(withDefault(null)),
      files: Schema.Array(Text).pipe(withDefault(defaultSetupFiles)),
    }).pipe(withDefault({})),
  }).pipe(withDefault({})),
  /**
   * What the project's machine must have, checked at each run's start, before any ticket runs, and
   * in `tutti init` (Requirement); none by default.
   */
  requires: Requires.pipe(withDefault([])),
  workers: Schema.Struct({
    /** The MCP servers workers get, by name; none by default (§ 15, Q5). */
    mcp_servers: Schema.Array(Text).pipe(withDefault([])),
    permission_mode: choice(permissionModes, unsuitedModes).pipe(withDefault("auto")),
    /** high by default; null: Claude Code's own default. */
    effort: Effort.pipe(withDefault("high")),
    /** null: Claude Code's own default. */
    model: Schema.NullOr(Text).pipe(withDefault(null)),
    /** How long a ticket's worker may go on, from dispatch; null: no limit. */
    ticket_limit: Schema.NullOr(PositiveDuration).pipe(withDefault(null)),
    /** Whether workers get AskUserQuestion (§ 15, Q3). */
    ask_user_question: Schema.Boolean.pipe(withDefault(true)),
    /** Runs the workers' commands in Claude Code's sandbox; null: they run without one. */
    sandbox: Schema.NullOr(SandboxBlock).pipe(withDefault(null)),
    /**
     * The files a ticket's worker may edit, by the ticket's label, as globs (a name without a slash
     * matches in any folder, one ending in a slash is a folder): src/agent/editLimit.ts. A label
     * not here limits nothing.
     */
    label_paths: Schema.Record(Text, Schema.Array(Text)).pipe(withDefault({})),
  }).pipe(withDefault({})),
  /**
   * The versions of tutti's templates the project's worker prompt, verifier, test writer and
   * create-check-suite skill came from, as `tutti init` writes them (src/init/templates.ts); 0 for a
   * file written before versions were recorded, or not written, whose text is read for each
   * change's words instead.
   */
  templates: Schema.Struct({
    worker_prompt: Count.pipe(withDefault(0)),
    verifier: Count.pipe(withDefault(0)),
    test_writer: Count.pipe(withDefault(0)),
    check_suite_skill: Count.pipe(withDefault(0)),
  }).pipe(withDefault({})),
  organs: Schema.Struct({
    /** null: each organ's own. */
    effort: Effort.pipe(withDefault(null)),
    /** null: each organ's own. */
    model: Schema.NullOr(Text).pipe(withDefault(null)),
    triage: Schema.Boolean.pipe(withDefault(true)),
    review: Schema.Boolean.pipe(withDefault(true)),
    /** The critic, which reviews merged work mid-run and files follow-ups (src/run/critic.ts). */
    critic: Schema.Boolean.pipe(withDefault(true)),
    /** The critic reviews every this many merges; 0: only those in the worst decile. */
    critic_every: Count.pipe(withDefault(5)),
    /** The most tickets the critic files in a run. */
    critic_tickets: Count.pipe(withDefault(5)),
    /**
     * The auditor, which reads each ended ticket's transcript against a rubric for its scorecard
     * (src/run/auditor.ts): off by default, as it costs a model turn a ticket.
     */
    auditor: Schema.Boolean.pipe(withDefault(false)),
    /** Gone with the screen organ (retiredOrganKeys): read whatever it is, and ignored. */
    screen: Schema.optionalKey(Schema.Unknown),
    /** Gone with the plan organ (retiredOrganKeys): read whatever it is, and ignored. */
    plan: Schema.optionalKey(Schema.Unknown),
  }).pipe(withDefault({})),
  /** The playbook of lessons from the project's own tickets (src/run/playbook.ts). */
  playbook: Schema.Struct({
    /** false: no reflection, no lessons in workers' prompts, nothing measured. */
    enabled: Schema.Boolean.pipe(withDefault(true)),
    /** The reflector reads every this many ended tickets; 0: only after a cluster of failures. */
    reflect_every: Count.pipe(withDefault(5)),
    /** The most lessons one reflection proposes. */
    lessons_proposed: Count.pipe(withDefault(3)),
    /** The most lessons a worker's prompt gets. */
    lessons_injected: Count.pipe(withDefault(5)),
    /** A lesson is judged after this many uses, its effect against its holdout's. */
    judged_after: Count.pipe(withDefault(10)),
    /** The most lessons the pool holds; a new one past it displaces another. */
    pool_cap: Count.pipe(withDefault(30)),
  }).pipe(withDefault({})),
  /** A spec run's breakdown (§ 4.14). */
  spec: Schema.Struct({
    /** How long a headless breakdown may take. */
    timeout: PositiveDuration.pipe(withDefault("60m")),
    /** The effort it runs at; null: Claude Code's own default. */
    effort: Effort.pipe(withDefault("high")),
  }).pipe(withDefault({})),
  queue: Schema.Struct({
    /** The issue types never taken from `bd ready`; [] takes every type. */
    exclude_types: Schema.Array(IssueType).pipe(withDefault(["epic"])),
    /**
     * false starts tickets side by side even when their footprints share a function or an area
     * label, and warns of none sharing a file.
     */
    footprint: Schema.Boolean.pipe(withDefault(true)),
    /**
     * The files two tickets share without a warning as one starts beside the other, a `tutti plan`
     * link or a conflict wait, as paths or globs (a name without a slash matches in any folder):
     * those nearly every ticket edits in place, whose conflicts are cheap to resolve, as the
     * features map. None by default.
     */
    shared_files: Schema.Array(Text)
      .annotate({
        description:
          "files two tickets share without a warning, a tutti plan link or a conflict wait: paths or globs, a name without a slash matching in any folder",
      })
      .pipe(withDefault([])),
  }).pipe(withDefault({})),
  /** The Linear sync, on with the block and off without it: no default, as no key turns it on. */
  linear: Schema.optionalKey(LinearSettings),
  /**
   * The paths that are no part of the project's own files, as globs (a name without a slash matches
   * in any folder): copies of other projects', as a subtree, which no footprint names
   * (src/run/vendored.ts). For a project that doesn't mark them `linguist-vendored`
   * in .gitattributes, which counts as well. None by default.
   */
  vendored: Schema.Array(Text)
    .annotate({
      description:
        "paths that are no part of the project's own files, as a vendored subtree: globs, a name without a slash matching in any folder",
    })
    .pipe(withDefault([])),
  merge: Schema.Struct({
    /** false sets a finished ticket whose rebase conflicts aside at once. */
    resolve_conflicts: Schema.Boolean.pipe(withDefault(true)),
    /** How long its worker may take to resolve the conflicts. */
    resolve_timeout: PositiveDuration.pipe(withDefault("20m")),
    /**
     * How long a ticket waiting to merge waits for one still resolving a conflict in a file its
     * branch changes (src/run/conflictWait.ts); "0" has it wait for none with its worker.
     */
    conflict_wait: NonNegativeDuration.pipe(withDefault("15m")),
    /** How many times a check failing before a merge is handed back; 0 sets it aside at once. */
    check_hand_backs: Count.pipe(withDefault(2)),
    /**
     * How many of the tickets waiting to merge are checked ahead of their turn, each rebased onto
     * the branch ahead as that one is checked (mergetrain.ts); 0 checks each in its turn alone.
     */
    train: Count.pipe(withDefault(1)),
    /**
     * Whether a finished ticket's branch is checked early, rebased onto the base in a checkout of
     * its own while its worker's verifier runs, so that its turn merges it with no second check
     * when nothing changed since (src/run/earlyCheck.ts); false runs none.
     */
    early_check: Schema.Boolean.pipe(withDefault(true)),
  }).pipe(withDefault({})),
  environment_hold: Schema.Struct({
    /** How many tickets in a row failing at once hold the run; 0 turns the hold off. */
    count: Count.pipe(withDefault(2)),
    /** How soon after dispatch a worker failing counts as failing at once. */
    window: PositiveDuration.pipe(withDefault("2m")),
    /** How long after the hold, once nothing runs, the run probes the machine; "0": no probe. */
    probe: NonNegativeDuration.pipe(withDefault("10m")),
  }).pipe(withDefault({})),
  ui: Schema.Struct({
    /** The project's default colour scheme (§ 7.11); the user config's choice wins over it. */
    colour_scheme: Text.pipe(withDefault("tutti")),
  }).pipe(withDefault({})),
}).annotate({ title: "tutti settings", description: "a project's .tutti/settings.json" })

export type Settings = typeof Settings.Type

/**
 * The keys the settings no longer read, each with what the START block says of a file that still
 * has one. Such a file isn't refused, as an unknown key would be, and the key is ignored; the
 * published schema leaves the key out, so an editor flags it (scripts/gen-schemas.ts). None now:
 * keep_awake, retired for --keep-awake, is read again.
 */
export const retiredSettings: { readonly [K in keyof Settings]?: string } = {}

/**
 * The organs' keys no longer read, in the settings or the user config: their organs are gone, as
 * --feature talks a feature through with you. Such a file isn't refused, and the key is ignored with
 * a note; the published schemas leave it out, so an editor flags it (scripts/gen-schemas.ts).
 */
export const retiredOrganKeys = ["screen", "plan"] as const

/** What the START block says of each retired organ key `organs`, from `file`, still has. */
export const retiredOrganNotes = (organs: object, file: string): ReadonlyArray<string> =>
  retiredOrganKeys
    .filter((key) => Object.hasOwn(organs, key))
    .map(
      (key) =>
        `organs.${key} in ${file} is no longer read: the ${key} organ is gone, and --feature talks the feature through with you`,
    )

/** What the START block says of each retired key `settings` still has. */
export const retiredIn = (settings: Settings): ReadonlyArray<string> =>
  Object.entries(retiredSettings)
    .filter(([key]) => Object.hasOwn(settings, key))
    .map(([, warning]) => warning)

/** One entry of the requires list, as the settings decode it. */
export type Requirement = typeof Requirement.Type

/**
 * The checks a worker's session is told of and kept to: its own, the merge check and the full
 * check, as the run has them (AgentHost's takeChecks).
 */
export type WorkerChecks = Pick<Settings["checks"], "own" | "fast" | "full">

/**
 * The check commands `settings` name: the merge check, the full check and a worker's own. Their
 * files count as no ticket's in footprints, and a worker running one is testing.
 */
export const checkCommands = (settings: { readonly checks: WorkerChecks }): ReadonlyArray<string> =>
  [settings.checks.fast.command, settings.checks.full.command, settings.checks.own.command].filter(
    (command): command is string => command !== null,
  )

/**
 * The merge check's and the full check's commands, whose scripts' lines count as check commands
 * too in footprints (checkScripts.ts): not a worker's own, whose script runs what tickets change.
 */
export const scriptedChecks = (settings: Settings): ReadonlyArray<string> =>
  [settings.checks.fast.command, settings.checks.full.command].filter(
    (command): command is string => command !== null,
  )

/** Reads the settings of the project at `repo`; a missing file gives the defaults. */
export const readSettings = (repo: string) => readConfigFile(Settings, settingsPath(repo))
