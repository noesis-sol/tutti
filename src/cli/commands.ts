// tutti's commands (§ 8.1): `tutti` takes the run flags (§ 8.2), and its subcommands are in the
// table below. Each subcommand finds the project's main checkout from wherever it is started, a
// ticket's worktree included, since that is where an agent answering a request runs; but `tutti
// requires`, which reads and writes the checkout it is started in, so that a worker changing the
// list in its worktree checks its own list and writes its own README.
import { join } from "node:path"
import {
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
  type Scope,
} from "effect"
import { Argument, Command, Flag } from "effect/cli"
import pkg from "../../package.json" with { type: "json" }
import { Account } from "../agent/Account.ts"
import { readRequestFile, requestIdPattern } from "../agent/attentionFiles.ts"
import { ClaudeCode } from "../agent/ClaudeCode.ts"
import { buildTarget, resolveClaude } from "../agent/claudeBinary.ts"
import { claudeConfigFile } from "../agent/mcp.ts"
import { answer, list, show, showJson, takenLine } from "../answer/answer.ts"
import {
  answerQuestion,
  listQuestions,
  NoSuchQuestion,
  questionAnswerWords,
  questionsSection,
  type Talker,
  talkAnswer,
} from "../answer/questions.ts"
import { AppConfig, SetupProblem } from "../core/AppConfig.ts"
import { type AnswerWord, answerWords } from "../core/answerWith.ts"
import { linearKeyVariable, WorkerEnv, workerEnv } from "../core/env.ts"
import { Log } from "../core/log.ts"
import { scoutCostSteps, scoutSearch } from "../init/checks.ts"
import {
  type ChecksFlags,
  cancelledLine,
  type InitFlags,
  type InitForm,
  type InitSummary,
  init,
  summaryLines,
} from "../init/init.ts"
import { lineForm } from "../init/lineForm.ts"
import { setChecks } from "../init/setChecks.ts"
import { InitFailed, InitStopped, liveMachine, type Step, stepLine } from "../init/steps.ts"
import { initUpdate, updateLines } from "../init/update.ts"
import { parseMcpNames } from "../init/workers.ts"
import { layer as languageModelLayer } from "../organs/AgentSdkLanguageModel.ts"
import { Organs } from "../organs/Organs.ts"
import { plan } from "../plan/plan.ts"
import {
  initCancelled,
  initHeader,
  initSteps,
  initStoppedLine,
  initSummary,
} from "../print/initSummary.ts"
import {
  cliFlags,
  count,
  noFlags,
  oneOf,
  onOff,
  positiveTime,
  type Reader,
  type RunFlags,
  runFlags,
} from "../project/flags.ts"
import { tuttiSchemeLoaded } from "../project/scheme.ts"
import { efforts, maxConcurrent } from "../project/settings.ts"
import { exitCodes } from "../run/holds.ts"
import { listen } from "../run/quit.ts"
import { load, loadLenient, withScheme } from "../run/resolveConfig.ts"
import { checkGit, findRepository } from "../run/startup.ts"
import { Beads, beadsWhy } from "../services/Beads.ts"
import { Git, GitWriter } from "../services/Git.ts"
import { LinearApi } from "../services/LinearApi.ts"
import { OrganCost } from "../services/OrganCost.ts"
import { RunLock } from "../services/RunLock.ts"
import * as Tty from "../services/Tty.ts"
import { sanitize, sanitizeLine } from "../text/sanitize.ts"
import { initFormKind, openInitForm } from "../ui/InitForm.tsx"
import { checksHeading, type FormHeading, initHeading } from "../ui/initTitle.ts"
import { streamInput } from "../ui/plain/forms.ts"
import { FormCancelled } from "../ui/questions.ts"
import { open as openRenderer } from "../ui/renderer.ts"
import {
  type Appearance,
  appearanceOf,
  makeTheme,
  outputAppearance,
  type Theme,
} from "../ui/theme.ts"
import { releaseKeys } from "../update/keys.ts"
import { type Build, githubReleases, update } from "../update/update.ts"
import { colours } from "./colours.ts"
import { linearSetup, linearSetupExits, lineQuestions, unaskedQuestions } from "./linear.ts"
import { login, runInTerminal } from "./login.ts"
import { playbook, playbookAct, playbookExits } from "./playbook.ts"
import { requires, requiresExits } from "./requires.ts"
import { buildKind, tuttiVersion } from "./version.ts"

/** The main checkout of the repository `dir` is in: the first of its worktrees. */
export const mainCheckout = (dir: string) =>
  Effect.gen(function* () {
    const git = yield* Git
    const problem = yield* checkGit(dir)
    if (Option.isSome(problem)) return yield* Effect.fail(problem.value)
    const worktrees = yield* git.worktrees(dir)
    const main = worktrees[0]
    if (main === undefined) return yield* Effect.fail(`${dir} has no main checkout`)
    return main.path
  }).pipe(
    Effect.mapError((error) =>
      typeof error === "string"
        ? error
        : error._tag === "GitFailed"
          ? `${dir} isn't in a git repository: ${error.stderr.trim()}`
          : `git took too long to list ${dir}'s worktrees`,
    ),
    Effect.provide(Git.layer()),
    Effect.provide(GitWriter.layer),
  )

/** The checkout `dir` is in, a linked worktree's own folder: git rev-parse --show-toplevel. */
export const checkoutOf = (dir: string) =>
  Effect.gen(function* () {
    const git = yield* Git
    return yield* git.topLevel(dir)
  }).pipe(
    Effect.mapError((error) =>
      error._tag === "GitFailed"
        ? `${dir} isn't in a git checkout: ${error.stderr.trim()}`
        : `git took too long to find the top of ${dir}'s checkout`,
    ),
    Effect.provide(Git.layer()),
    Effect.provide(GitWriter.layer),
  )

/** A subcommand failed, and said why on stderr; tutti exits with status 1. */
export class CommandFailed extends Schema.TaggedError<CommandFailed>()("CommandFailed", {
  command: Schema.String,
}) {}

// A command's failure: its message on stderr, and CommandFailed.
const failedIn = (command: string) => (message: string) =>
  Effect.andThen(
    Console.error(`tutti ${command}: ${message}`),
    Effect.fail(new CommandFailed({ command })),
  )

const failed = failedIn("answer")

/** The main checkout `repo` finds, or the command's failure saying why it found none. */
const checkout = <E extends { readonly message: string } | string, R>(
  repo: Effect.Effect<string, E, R>,
  command: string,
) =>
  Effect.catch(repo, (error) =>
    failedIn(command)(typeof error === "string" ? error : error.message),
  )

/** Whether `word` is one of a request's answers. */
const isAnswerWord = (word: string): word is AnswerWord =>
  (answerWords as ReadonlyArray<string>).includes(word)

/** Whether the project at `top` has Beads, and so may have questions. */
const hasBeads = (top: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.exists(join(top, ".beads")).pipe(Effect.orElseSucceed(() => false)),
  )

/** Where `tutti answer --talk` can't talk: a build without a session to talk in. */
export const noTalk = (): Talker<never> => () => Effect.fail("this tutti can't open a session")

/**
 * `tutti answer`, finding the main checkout with `repo`: the run's attention requests, and the
 * questions workers filed, read from Beads with `services` (src/answer/questions.ts); --talk talks
 * one through with the talk `talk` makes for the checkout (tutti-i0sz).
 */
export const answerCommand = <E extends { readonly message: string } | string, R, S, T = never>(
  repo: Effect.Effect<string, E, R>,
  services: (repo: string) => Layer.Layer<Beads | Git | RunLock, never, S>,
  talk: (repo: string) => Talker<T> = noTalk,
) =>
  Command.make(
    "answer",
    {
      request: Argument.String("id").pipe(
        Argument.withDescription("the request or question to answer, as tutti answer lists it"),
        Argument.optional,
      ),
      answer: Argument.String("answer").pipe(
        Argument.withDescription(
          `a request's allow, allow-run (allow for this run) or deny; a question's ${questionAnswerWords}`,
        ),
        Argument.optional,
      ),
      json: Flag.Boolean("json").pipe(
        Flag.withDescription("list the open requests as JSON, for scripts and agents"),
        Flag.withDefault(false),
      ),
      reason: Flag.String("reason").pipe(
        Flag.withDescription("with deny, the reason the worker is told"),
        Flag.optional,
      ),
      choice: Flag.String("choice").pipe(
        Flag.withDescription("a question's chosen option, once per question in order"),
        Flag.atLeast(0),
      ),
      confirm: Flag.Boolean("confirm").pipe(
        Flag.withDescription("allow a request held by the safety check (defaultToNo)"),
        Flag.withDefault(false),
      ),
      talk: Flag.Boolean("talk").pipe(
        Flag.withDescription(
          "talk the question through with Claude in the terminal first, then record the answer you settle on",
        ),
        Flag.withDefault(false),
      ),
    },
    (given) =>
      Effect.gen(function* () {
        const top = yield* checkout(repo, "answer")
        const beads = yield* hasBeads(top)
        if (Option.isNone(given.request)) {
          const requests = yield* list(top)
          if (given.json) return yield* Console.log(showJson(requests))
          const questions = beads
            ? yield* listQuestions.pipe(
                Effect.provide(services(top)),
                Effect.catch((error) =>
                  Effect.as(
                    Console.error(
                      `tutti answer: the open questions couldn't be read: ${beadsWhy(error)}`,
                    ),
                    [],
                  ),
                ),
              )
            : []
          return yield* Console.log(show(requests) + questionsSection(questions))
        }
        const id = given.request.value
        if (given.talk) {
          if (Option.isSome(given.answer) || given.json) {
            return yield* failed(`--talk talks ${id} through: give it no answer and no --json`)
          }
          if (!beads) return yield* failed(new NoSuchQuestion({ question: id }).message)
          return yield* talkAnswer(id, talk(top)).pipe(
            Effect.provide(services(top)),
            Effect.flatMap(Console.log),
            Effect.catch((error) => failed(error.message)),
          )
        }
        // A request open under that ID is answered as one; any other ID may be a question.
        const request = requestIdPattern.test(id) ? yield* readRequestFile(top, id) : undefined
        if (request === undefined && beads) {
          if (Option.isNone(given.answer)) {
            return yield* failed(`say how to answer ${id}: ${questionAnswerWords}`)
          }
          return yield* answerQuestion(id, given.answer.value).pipe(
            Effect.provide(services(top)),
            Effect.flatMap(Console.log),
            Effect.catch((error) => failed(error.message)),
          )
        }
        const word = Option.getOrUndefined(given.answer)
        if (word === undefined || !isAnswerWord(word)) {
          return yield* failed(`say how to answer request ${id}: allow, allow-run or deny`)
        }
        const answering = {
          request: id,
          answer: word,
          ...(Option.isSome(given.reason) ? { reason: given.reason.value } : {}),
          choices: given.choice,
          confirm: given.confirm,
        }
        yield* answer(top, answering).pipe(
          Effect.andThen(Console.log(takenLine(answering))),
          Effect.catch((error) => failed(error.message)),
        )
      }),
  ).pipe(
    Command.withDescription(
      "list the run's open attention requests and the open questions, or answer one: tutti answer <request-id> allow|allow-run|deny, or tutti answer <question> <option or your own answer>, or tutti answer --talk <question> to talk it through with Claude first",
    ),
  )

/** bd, git and the run lock in the project at `repo`, for `tutti plan`. */
export const planServices = (repo: string) =>
  Layer.mergeAll(
    Beads.layer({ cwd: repo }),
    Git.layer().pipe(Layer.provide(GitWriter.layer)),
    RunLock.layer,
  )

/** `tutti plan`, finding the main checkout with `repo` and reading it with `services`. */
export const planCommand = <E extends { readonly message: string } | string, R, S>(
  repo: Effect.Effect<string, E, R>,
  services: (repo: string) => Layer.Layer<Beads | Git | RunLock, never, S>,
) =>
  Command.make(
    "plan",
    {
      apply: Flag.Boolean("apply").pipe(
        Flag.withDescription("add the proposed links with bd dep add"),
        Flag.withDefault(false),
      ),
    },
    (given) =>
      Effect.gen(function* () {
        const top = yield* checkout(repo, "plan")
        yield* plan(top, given.apply).pipe(
          Effect.provide(services(top)),
          Effect.catch(failedIn("plan")),
        )
      }),
  ).pipe(
    Command.withDescription(
      "propose blocks links between the open tickets that touch the same code, so they run one after the other, the higher-priority ticket first: tickets naming the same function, or working on the same file of at most 200 lines unless both name different functions it mentions. Without --apply it only prints the proposal",
    ),
  )

/** The variables tutti login reads: the rest of the configuration is left at its defaults. */
const loginVariables = [runFlags.claude.variable, runFlags.billing.variable]

/**
 * `tutti login`, its probe run in the main checkout `repo` finds, or in the folder it was started
 * in outside a repository: the login is the user's, not the project's.
 */
export const loginCommand = <E, R>(repo: Effect.Effect<string, E, R>) =>
  Command.make(
    "login",
    {
      claude: runFlags.claude.flag.pipe(
        Flag.withDescription(
          `log in with this Claude Code instead of the embedded one [${runFlags.claude.variable}]`,
        ),
      ),
    },
    (given) =>
      Effect.gen(function* () {
        const top = yield* Effect.orElseSucceed(repo, () => process.cwd())
        // The login reads --claude (TUTTI_CLAUDE) and the billing: no other variable, and the
        // settings' problems only leave their defaults, so a project's setup never stops it.
        const read = yield* loadLenient(
          { ...noFlags, claude: given.claude },
          top,
          loginVariables,
          process.cwd(),
        )
        for (const problem of read.userProblems) yield* Console.error(`tutti login: ${problem}`)
        const configured =
          read.problems.length === 0
            ? Effect.void
            : Effect.fail(new SetupProblem({ problems: read.problems }))
        yield* configured.pipe(
          Effect.andThen(
            login(runInTerminal, Account.layer, (claude) => resolveClaude(claude, process.cwd())),
          ),
          Effect.provideService(AppConfig, read.value),
          Effect.catch((error) =>
            Effect.andThen(
              Effect.forEach(error.message.split("\n"), (problem) =>
                Console.error(`tutti login: ${problem}`),
              ),
              Effect.fail(new CommandFailed({ command: "login" })),
            ),
          ),
        )
      }),
  ).pipe(
    Command.withDescription(
      "log in to Claude with Claude Code's own login (claude auth login), then say which account and billing workers get",
    ),
  )

/**
 * `tutti colours`, reading the settings of the main checkout `repo` finds, or only the user's
 * outside a repository: it previews the scheme named, else the one in use by default.
 */
export const coloursCommand = <E, R>(repo: Effect.Effect<string, E, R>) =>
  Command.make(
    "colours",
    {
      name: Argument.String("name").pipe(
        Argument.withDescription("the scheme to preview (default: the one in use)"),
        Argument.optional,
      ),
    },
    (given) =>
      Effect.gen(function* () {
        const top = yield* Effect.orElseSucceed(repo, () => process.cwd())
        // The setup's problems don't stop the preview: what has one gives the next in § 7.11's
        // order, and they are said with the scheme's own.
        const read = yield* loadLenient({ ...noFlags, colourScheme: given.name }, top)
        const config = yield* withScheme(read.value)
        const unusable = yield* colours.pipe(
          Effect.provideService(AppConfig, config),
          Effect.provide(Tty.layer),
          Effect.match({ onSuccess: () => [], onFailure: (error) => error.split("\n") }),
        )
        const problems = [
          ...read.problems,
          ...read.userProblems,
          ...read.settingsProblems,
          ...unusable,
        ]
        if (problems.length > 0) {
          yield* Effect.forEach(problems, (problem) => Console.error(`tutti colours: ${problem}`))
          return yield* new CommandFailed({ command: "colours" })
        }
      }),
  ).pipe(
    Command.withDescription(
      "preview a colour scheme, the one in use by default: every role's colour and where it comes from, a mock of the dashboard, and anything that keeps the scheme from being used, which exits 1",
    ),
  )

/** `tutti playbook`, in the main checkout `repo` finds, beside a run or between runs. */
export const playbookCommand = <E extends { readonly message: string } | string, R>(
  repo: Effect.Effect<string, E, R>,
) =>
  Command.make(
    "playbook",
    {
      action: Argument.String("action").pipe(
        Argument.withDescription("approve, edit or retire; without it, the lessons are listed"),
        Argument.optional,
      ),
      id: Argument.String("id").pipe(
        Argument.withDescription("the lesson, as the list names it"),
        Argument.optional,
      ),
      text: Argument.String("text").pipe(
        Argument.withDescription("edit: the lesson's new words"),
        Argument.optional,
      ),
    },
    (given) =>
      Effect.gen(function* () {
        const error = (line: string) => process.stderr.write(`${line}\n`)
        const act = playbookAct(
          Option.getOrUndefined(given.action),
          Option.getOrUndefined(given.id),
          Option.getOrUndefined(given.text),
        )
        if (typeof act === "string") {
          error(`tutti playbook: ${act}`)
          process.exitCode = exitCodes.setup
          return
        }
        const found = yield* Effect.result(repo)
        if (Result.isFailure(found)) {
          const why = found.failure
          error(`tutti playbook: ${typeof why === "string" ? why : why.message}`)
          process.exitCode = exitCodes.setup
          return
        }
        process.exitCode = yield* playbook(found.success, act, {
          out: (line) => process.stdout.write(`${line}\n`),
          error,
        })
      }),
  ).pipe(
    Command.withDescription(
      `list the lessons of the playbook, .tutti/playbook.jsonl, those proposed first, with their counts and effect against their holdout; approve <id> lets a proposed lesson reach workers, edit <id> <text> gives one new words, its counts begun again, retire <id> takes one out of workers' prompts. It works beside a run, whose next ticket reads the file afresh. ${playbookExits}`,
    ),
  )

/** `tutti requires`, in the checkout `repo` finds: the one it is started in, a worktree included. */
export const requiresCommand = <E extends { readonly message: string } | string, R>(
  repo: Effect.Effect<string, E, R>,
) =>
  Command.make(
    "requires",
    {
      noInstall: Flag.Boolean("no-install").pipe(
        Flag.withDescription("only check: run no install, and list what is missing"),
        Flag.withDefault(false),
      ),
      markdown: Flag.Boolean("markdown").pipe(
        Flag.withDescription(
          "check nothing: print the list as the README's section on what to install",
        ),
        Flag.withDefault(false),
      ),
      readme: Flag.Boolean("readme").pipe(
        Flag.withDescription(
          "check nothing: write that section into README.md, replacing the one between its markers or adding one at its end",
        ),
        Flag.withDefault(false),
      ),
    },
    (given) =>
      Effect.gen(function* () {
        const found = yield* Effect.result(repo)
        if (Result.isFailure(found)) {
          const error = found.failure
          yield* Console.error(
            `tutti requires: ${typeof error === "string" ? error : error.message}`,
          )
          process.exitCode = exitCodes.setup
          return
        }
        process.exitCode = yield* requires(found.success, given, {
          out: (line) => process.stdout.write(`${line}\n`),
          error: (line) => process.stderr.write(`${line}\n`),
        })
      }),
  ).pipe(
    Command.withDescription(
      `check what this machine must have for the project, the requires list in .tutti/settings.json of the checkout it is started in (a worktree's own), as each run does before its first ticket: run each entry's check, and for one that fails, its install, then check again. It prints each entry's state; what is still missing says its manual step, or why its install failed and where its output is. --markdown and --readme give the list as the README's section on what to install instead, for people to read. ${requiresExits}`,
    ),
  )

/** The theme `tutti linear setup` asks its questions in: the terminal's own colours. */
const linearTheme = makeTheme(tuttiSchemeLoaded.scheme, {
  appearance: "dark",
  depth: "256",
  noColor: true,
})

/**
 * `tutti linear setup`, in the main checkout `repo` finds, with bd from `services` and Linear's API
 * from `api`, given the environment's LINEAR_API_KEY: it asks as lines where stdin and stdout are a
 * terminal, and asks nothing elsewhere (src/cli/linear.ts).
 */
export const linearCommand = <E extends { readonly message: string } | string, R, S>(
  repo: Effect.Effect<string, E, R>,
  services: (repo: string) => Layer.Layer<Beads | Git | RunLock, never, S>,
  api: (key: string) => Layer.Layer<LinearApi> = LinearApi.live,
) =>
  Command.make("linear").pipe(
    Command.withDescription(
      "the Linear sync, on while .tutti/settings.json holds a linear block: tutti linear setup turns it on",
    ),
    Command.withSubcommands([
      Command.make(
        "setup",
        {
          team: Flag.String("team").pipe(
            Flag.withDescription("the Linear team's key, such as NOE: the team isn't asked"),
            Flag.optional,
          ),
        },
        (given) =>
          Effect.gen(function* () {
            const found = yield* Effect.result(repo)
            if (Result.isFailure(found)) {
              const why = found.failure
              yield* Console.error(
                `tutti linear setup: ${typeof why === "string" ? why : why.message}`,
              )
              process.exitCode = exitCodes.setup
              return
            }
            const top = found.success
            process.exitCode = yield* Effect.scoped(
              Effect.gen(function* () {
                const ask =
                  process.stdin.isTTY && process.stdout.isTTY
                    ? lineQuestions({
                        input: yield* streamInput(process.stdin),
                        write: (text) => process.stdout.write(text),
                        theme: linearTheme,
                      })
                    : unaskedQuestions
                return yield* linearSetup(
                  top,
                  process.env[linearKeyVariable],
                  ask,
                  Option.getOrUndefined(given.team),
                  {
                    out: (line) => process.stdout.write(`${line}\n`),
                    error: (line) => process.stderr.write(`${line}\n`),
                  },
                  api,
                ).pipe(Effect.provide(services(top)))
              }),
            )
          }),
      ).pipe(
        Command.withDescription(
          `turn the Linear sync on for this project: with ${linearKeyVariable} in the environment, it reads the teams the key reaches and asks which (--team names it), reads the team's workflow states, shows how Beads' statuses map to them, asking which state a status takes where the team has more than one of its type, and writes bd's linear.* configuration (bd config set) and the linear block of .tutti/settings.json. Issues in Linear's Backlog are pulled deferred, held until moved to Todo. Run again, it changes only what differs and says what it changed. Without a key it says where to create one and how to export it, and writes nothing; the key is never stored or printed. Without a terminal it asks nothing, each state the first of its type. ${linearSetupExits}`,
        ),
      ),
    ]),
  )

/** What the running tutti is, for tutti update and a run's daily check for a newer release. */
export const thisBuildKind = (): Build["kind"] => buildKind(buildTarget())

/** The running tutti, for tutti update: the compiled binary, or Bun running it from source. */
export const thisBuild = Effect.map(tuttiVersion, (shown): Build => {
  const target = buildTarget()
  return {
    version: pkg.version,
    shown,
    kind: thisBuildKind(),
    target,
    exe: process.execPath,
  }
})

/** `tutti update`: the running build from the latest GitHub Release, verified with the release keys. */
export const updateCommand = Command.make(
  "update",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDescription(
        "only say whether a newer release is out, exiting 1 when one is; change nothing",
      ),
      Flag.withDefault(false),
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription(
        "replace a build from a clone, or one newer than the latest release, too",
      ),
      Flag.withDefault(false),
    ),
  },
  (given) =>
    Effect.gen(function* () {
      const code = yield* update(given, yield* thisBuild, {
        releases: githubReleases,
        keys: releaseKeys,
        say: {
          out: (line) => process.stdout.write(`${line}\n`),
          error: (line) => process.stderr.write(`${line}\n`),
        },
      })
      process.exitCode = code
    }),
).pipe(
  Command.withDescription(
    "replace this tutti with the latest GitHub Release's binary for its platform, once the signature of the release's checksums.txt verifies with a release key built into tutti and the archive's SHA-256 matches it. A build from a clone is replaced only with --force; the npm package is updated with the package manager. Exit codes: 0 updated or nothing to do (--check: none newer), 1 --check: a newer release is out, 2 refused (a build from a clone, tutti run from source or from the npm package, a folder it can't write in), 4 the update failed",
  ),
)

/** An init flag's text: absent unless given. */
const initFlag = (
  name: string,
  description: string,
  options: { readonly alias?: string; readonly metavar?: string; readonly onOff?: true } = {},
) => {
  let flag = Flag.String(name).pipe(
    Flag.withDescription(description),
    Flag.withMetavar(options.metavar ?? (options.onOff ? "on|off" : "value")),
  )
  if (options.onOff) flag = Flag.withOptionalValue(flag, "true")
  if (options.alias !== undefined) flag = Flag.withAlias(flag, options.alias)
  return Flag.optional(flag)
}

/** tutti init's flags, each read by readInitFlags. */
export const initFlags = {
  checkFast: initFlag(
    "check-fast",
    `the command scripts/check-fast.sh runs, the merge check (lint, build, the fast tests); "" for a check that passes at once`,
    { alias: "check", metavar: "command" },
  ),
  checkFull: initFlag(
    "check-full",
    `the slower suites' command, which scripts/check-full.sh runs after check-fast.sh, once at the end of a run; "" for none`,
    { metavar: "command" },
  ),
  noChecks: initFlag(
    "no-checks",
    "leave the checks for later, as for a project with no code yet: no scout and no check question; a runner that is missing is written checking nothing, one there is kept, and no test work is filed (not with --check-fast or --check-full)",
    { onOff: true },
  ),
  checkFastTimeout: initFlag(
    "check-fast-timeout",
    "how long check-fast may run on a ticket before it merges, e.g. 5m (default 30m)",
    { alias: "check-timeout", metavar: "time" },
  ),
  checkFullTimeout: initFlag(
    "check-full-timeout",
    "how long check-full may run at the end of a run, e.g. 90m (default 60m)",
    { metavar: "time" },
  ),
  setup: initFlag(
    "setup",
    `the command that installs the dependencies in a worktree, run in each new one before its worker and before check-fast when a rebase changes a lockfile, e.g. "npm ci"; "" for none (offered for a lockfile when omitted; an existing setting is kept)`,
    { metavar: "command" },
  ),
  concurrent: initFlag(
    "concurrent",
    `tickets to run at the same time by default, 1 to ${maxConcurrent} (asked when omitted)`,
    { alias: "c", metavar: "N" },
  ),
  workerModel: initFlag(
    "worker-model",
    `the model every worker uses, by its family's alias (opus, fable, sonnet, haiku) or a model's ID; "" for Claude Code's own default (asked when omitted, opus without a terminal; a model the settings name is kept)`,
    { metavar: "model" },
  ),
  workerEffort: initFlag(
    "worker-effort",
    `the effort every worker runs at: ${efforts.join(", ")} (asked when omitted, high without a terminal; an effort the settings name is kept)`,
    { metavar: "level" },
  ),
  mcp: initFlag(
    "mcp",
    `the MCP servers workers get, by name, comma-separated, e.g. postgres,firecrawl; "" for none (asked when omitted)`,
    { metavar: "names" },
  ),
  changelogUnion: initFlag(
    "changelog-union",
    "add 'CHANGELOG.md merge=union' to .gitattributes, so two tickets' changelog entries don't conflict (asked when omitted; =false declines)",
    { onOff: true },
  ),
  installBeads: initFlag(
    "install-beads",
    "install Beads (bd) where it is missing, with Homebrew or the Beads install script (asked when omitted; =false declines)",
    { onOff: true },
  ),
  verifier: initFlag(
    "verifier",
    "write .claude/agents/verifier.md, a subagent that checks each ticket's change against the ticket in a fresh context, and have the worker prompt run it before a worker closes its ticket (asked when omitted; =false declines)",
    { onOff: true },
  ),
  testWriter: initFlag(
    "test-writer",
    "write .claude/agents/test-writer.md, a subagent that writes each ticket's tests from its acceptance criteria in a fresh context, and have the worker prompt call it before a worker writes the code (asked when omitted; =false declines)",
    { onOff: true },
  ),
  linear: initFlag(
    "linear",
    `sync tickets with this Linear team, by its key, such as NOE, as tutti linear setup --team does, with ${linearKeyVariable} in the environment; =false declines (asked when omitted, No selected; a linear block the settings hold is kept)`,
    { metavar: "team|false" },
  ),
  prefix: initFlag(
    "prefix",
    "the Beads ticket prefix, IDs reading <prefix>-<hash>: lowercase letters, digits and hyphens, starting with a letter; a new Beads takes it, and an existing one's tickets are all renamed to it with bd rename-prefix (kept when not given)",
    { metavar: "name" },
  ),
  noMouse: initFlag(
    "no-mouse",
    "leave the mouse to the terminal, for its own selection: the form then takes keys only (default: the user config, else the form takes it)",
    { onOff: true },
  ),
  force: Flag.Boolean("force").pipe(
    Flag.withDescription("replace an existing .tutti/worker-prompt.md with the built-in template"),
    Flag.withDefault(false),
  ),
  update: Flag.Boolean("update").pipe(
    Flag.withDescription(
      "bring .tutti/worker-prompt.md, .claude/agents/verifier.md, .claude/agents/test-writer.md and the create-check-suite skill up to date with tutti's templates: rewrite only the sections the templates changed since they were written, keeping the rest of each file, record the templates' versions in .tutti/settings.json, and print the diff to commit; it asks nothing and takes no other flag",
    ),
    Flag.withDefault(false),
  ),
}

/** The texts of init's flags, as effect/cli parsed them. */
export type InitFlagTexts = {
  readonly [K in Exclude<
    keyof typeof initFlags,
    "force" | "update" | "linear"
  >]: Option.Option<string>
} & {
  readonly force: boolean
  readonly update?: boolean
  readonly linear?: Option.Option<string>
}

/** --linear's value: a Linear team's key, or false (0, false, no, off). */
const linearTeam: Reader<string | false> = (text) => {
  const off = onOff(text)
  if (Result.isSuccess(off) && !off.success) return Result.succeed(false)
  return Result.isFailure(off) && /^[A-Za-z0-9]+$/.test(text)
    ? Result.succeed(text)
    : Result.fail(`must be a Linear team's key, such as NOE, or false (got '${text}')`)
}

/** Reads init's flags: their values, or every problem with them, each after `--name`. */
export const readInitFlags = (
  given: InitFlagTexts,
): Result.Result<InitFlags, ReadonlyArray<string>> => {
  const problems: Array<string> = []
  const read = <A>(name: string, text: Option.Option<string>, reader: Reader<A>) => {
    if (Option.isNone(text)) return {}
    const value = reader(text.value)
    if (Result.isFailure(value)) {
      problems.push(`--${name} ${value.failure}`)
      return {}
    }
    return { value: value.success }
  }
  const asIs: Reader<string> = (text) => Result.succeed(text)
  const pick = <K extends keyof InitFlags, A extends InitFlags[K]>(
    key: K,
    read: { readonly value?: A },
  ) => (read.value === undefined ? {} : { [key]: read.value })
  const flags: InitFlags = {
    ...pick("concurrent", read("concurrent", given.concurrent, count(1, maxConcurrent))),
    ...pick(
      "workerModel",
      read("worker-model", given.workerModel, (text) =>
        Result.succeed(text.trim() === "" ? null : text.trim()),
      ),
    ),
    ...pick("workerEffort", read("worker-effort", given.workerEffort, oneOf(efforts))),
    ...pick(
      "mcp",
      read("mcp", given.mcp, (text) => Result.succeed(parseMcpNames(text))),
    ),
    ...pick("changelogUnion", read("changelog-union", given.changelogUnion, onOff)),
    ...pick("installBeads", read("install-beads", given.installBeads, onOff)),
    ...pick("verifier", read("verifier", given.verifier, onOff)),
    ...pick("testWriter", read("test-writer", given.testWriter, onOff)),
    ...pick("linear", read("linear", given.linear ?? Option.none(), linearTeam)),
    ...pick("prefix", read("prefix", given.prefix, asIs)),
    ...pick("checkFast", read("check-fast", given.checkFast, asIs)),
    ...pick("checkFull", read("check-full", given.checkFull, asIs)),
    ...pick("noChecks", read("no-checks", given.noChecks, onOff)),
    ...pick("checkFastTimeout", read("check-fast-timeout", given.checkFastTimeout, positiveTime)),
    ...pick("checkFullTimeout", read("check-full-timeout", given.checkFullTimeout, positiveTime)),
    ...pick("setup", read("setup", given.setup, asIs)),
    ...pick("noMouse", read("no-mouse", given.noMouse, onOff)),
    force: given.force,
    ...(given.update === true ? { update: true } : {}),
  }
  // A flag given counts whether or not its value read, so every problem is said at once.
  const others = Object.entries(given).some(
    ([key, text]) =>
      key !== "force" && key !== "update" && Option.isOption(text) && Option.isSome(text),
  )
  if (flags.noChecks === true) {
    const clashing = [
      ...(Option.isSome(given.checkFast) ? ["--check-fast"] : []),
      ...(Option.isSome(given.checkFull) ? ["--check-full"] : []),
    ]
    if (clashing.length > 0) {
      problems.push(
        `--no-checks leaves the checks for later, which ${clashing.join(" and ")} ${clashing.length === 1 ? "sets" : "set"}: give one or the other`,
      )
    }
  }
  if (given.update === true && (given.force || others)) {
    problems.push("--update takes no other flag: run tutti init without it to change the rest")
  }
  return problems.length > 0 ? Result.fail(problems) : Result.succeed(flags)
}

/**
 * Whether init's form takes the mouse (§ 7.3): not with --no-mouse, else as the user config's
 * `mouse` says, where init could read it; else it does.
 */
export const initMouse = (flags: InitFlags, mouse: Option.Option<boolean>): boolean =>
  flags.noMouse === undefined ? Option.getOrElse(mouse, () => true) : !flags.noMouse

/**
 * `text` for a terminal, sanitised (§ 7.10) as it may carry bd's output or a committed settings
 * file's key: each of its lines kept, as a refusal may list problems a line each.
 */
export const stderrText = (text: string): string =>
  sanitize(text).split("\n").map(sanitizeLine).join("\n")

/** init stopped, having said why: it exits with status 2 and the project as it was. */
const initStopped = (lines: ReadonlyArray<string>) =>
  Effect.andThen(
    Effect.forEach(lines, (line) => Console.error(stderrText(line))),
    Effect.sync(() => {
      process.exitCode = exitCodes.setup
    }),
  )

/** init's steps as it prints them: in `theme`'s styles where it has one, `width` columns wide. */
const printedSteps = (steps: ReadonlyArray<Step>, theme: Theme | null, width: number) =>
  theme === null ? steps.map(stepLine) : initSteps(steps, theme, width)

/**
 * What init says when a stop stopped it, and its exit code: the scout's step (scoutCostSteps) and
 * the steps it took, on stdout, in `theme`'s styles where it has one, `width` columns wide; then on
 * stderr that it stopped, and where; 130, as an interrupted run's.
 */
export const stoppedEnding = (
  stopped: InitStopped,
  theme: Theme | null,
  width: number,
  scout: ReadonlyArray<Step> = [],
  program = "tutti init",
) => ({
  stdout: printedSteps([...scout, ...stopped.steps], theme, width),
  stderr:
    theme === null
      ? `${program}: ${stderrText(stopped.message)}`
      : initStoppedLine(theme, stopped.words),
  code: exitCodes.interrupted,
})

/**
 * What init says when one of its steps failed, and its exit code: the scout's step and the steps it
 * took before it, on stdout, in `theme`'s styles where it has one, `width` columns wide; then on
 * stderr why it failed; 2, as a setup problem's.
 */
export const failedEnding = (
  failed: InitFailed,
  theme: Theme | null,
  width: number,
  scout: ReadonlyArray<Step> = [],
  program = "tutti init",
) => ({
  stdout: printedSteps([...scout, ...failed.steps], theme, width),
  stderr: `${program}: ${stderrText(failed.message)}`,
  code: exitCodes.setup,
})

/**
 * What init says when its form was cancelled, and its exit code: the scout's step, where it ran, on
 * stdout, in `theme`'s styles where it has one, `width` columns wide, as the scout spent what it
 * cost though init changed nothing; then on stderr that it was cancelled; 2, as a setup problem's.
 */
export const cancelledEnding = (
  scout: ReadonlyArray<Step>,
  theme: Theme | null,
  width: number,
) => ({
  stdout: printedSteps(scout, theme, width),
  stderr: theme === null ? cancelledLine : initCancelled(theme),
  code: exitCodes.setup,
})

/**
 * init's summary with the scout's step first, as the scout ran before the steps it took: what its
 * calls cost (scoutCostSteps).
 */
export const withScout = (summary: InitSummary, scout: ReadonlyArray<Step>): InitSummary =>
  scout.length === 0 ? summary : { ...summary, steps: [...scout, ...summary.steps] }

/** Where init and tutti checks work: the main checkout, its git folder, and the branch it is on. */
interface Located {
  readonly repo: string
  readonly commonDir: string
  readonly branch: string
}

/**
 * The main checkout the folder `cwd` is in, for `program` (tutti init, tutti checks): with its git
 * folder and its branch; null where it is in none, or in a linked worktree, having said so (exit 2).
 */
const locate = (cwd: string, program: string) =>
  Effect.gen(function* () {
    const found = yield* findRepository(cwd)
    if (Result.isFailure(found)) {
      yield* initStopped([`${program}: ${found.failure}`])
      return null
    }
    const { repo, linked } = found.success
    if (linked !== null) {
      yield* initStopped([
        `${program}: ${linked} is a linked worktree. Run this from the main checkout.`,
      ])
      return null
    }
    const git = yield* Git
    const commonDir = yield* Effect.result(git.commonDir(repo))
    if (Result.isFailure(commonDir)) {
      yield* initStopped([`${program}: tutti cannot find the git folder of ${repo}`])
      return null
    }
    const branch = Option.getOrElse(
      yield* git.currentBranch(repo).pipe(Effect.orElseSucceed(() => Option.none<string>())),
      () => "HEAD",
    )
    return { repo, commonDir: commonDir.success, branch } satisfies Located
  })

/**
 * The configuration of a run in the project at `repo`, started from `cwd`; and the scout under it,
 * over the Agent SDK with the login the probe finds, its calls' cost totalled in `organCost`.
 */
const scoutIn = (repo: string, cwd: string) =>
  Effect.gen(function* () {
    const configure = Effect.gen(function* () {
      const config = yield* load(noFlags, repo)
      const claude = yield* resolveClaude(config.claude, cwd)
      if (claude.problems.length > 0) return yield* new SetupProblem({ problems: claude.problems })
      return { ...config, claude: claude.path }
    })
    // init keeps no log, so the scout's organ cost lines go nowhere: its summary says what the
    // scout cost, from the total of the OrganCost below, read once init ends.
    const quietLog = Layer.succeed(
      Log,
      Log.of({
        write: () => Effect.void,
        writeWith: (_, record) => record,
        lines: Effect.succeed([]),
        startBlockEnd: Effect.succeed(0),
      }),
    )
    const organCost = yield* Effect.provide(
      Effect.gen(function* () {
        return yield* OrganCost
      }),
      Layer.provide(OrganCost.layer, quietLog),
    )
    const scout = Effect.gen(function* () {
      const config = yield* configure.pipe(Effect.mapError((problem) => problem.message))
      const withConfig = Layer.succeed(AppConfig, config)
      const probed = yield* Effect.flatMap(Account, (account) => account.probe).pipe(
        Effect.provide(Layer.provide(Account.layer, withConfig)),
        Effect.mapError((error) => error.message),
      )
      return yield* scoutSearch(repo).pipe(
        Effect.provide(
          Organs.layer.pipe(
            Layer.provideMerge(languageModelLayer),
            Layer.provideMerge(Layer.succeed(OrganCost, organCost)),
            Layer.provideMerge(ClaudeCode.layer),
            Layer.provideMerge(
              Layer.succeed(
                WorkerEnv,
                workerEnv({ subscription: probed.subscription, billing: config.billing }),
              ),
            ),
            Layer.provideMerge(Layer.mergeAll(withConfig, quietLog)),
          ),
        ),
      )
    })
    return { configure, scout, organCost }
  })

/** How init or tutti checks asks and says what it did. */
interface Asking {
  /** What its lines on stderr start with: `tutti init`, `tutti checks`. */
  readonly program: string
  /** Its form's title. */
  readonly heading: FormHeading
  readonly noMouse: boolean | undefined
  /** A spec run's setup without a terminal: no form. */
  readonly unattended: boolean
  /** A spec run's setup: its steps printed for the run to commit, not init's summary. */
  readonly forSpec?: boolean
  /** The scout's calls' cost, which its summary starts with. */
  readonly organCost: OrganCost["Service"]
}

/**
 * Runs `work` (init, or tutti checks) in the main checkout `repo`, with init's form: in its own
 * renderer where stdin and stdout are a terminal that draws one, in lines with TERM=dumb, else none,
 * when it asks nothing; then its summary on the main screen, or how it ended, with its exit code.
 */
const withInitForm = <R>(
  repo: string,
  asking: Asking,
  work: (
    form: InitForm | null,
    catchStops: (stop: () => void) => Effect.Effect<void, never, Scope.Scope>,
  ) => Effect.Effect<InitSummary, unknown, R>,
) =>
  Effect.gen(function* () {
    const { program, heading, unattended } = asking
    const tty = yield* Effect.provide(
      Effect.gen(function* () {
        return yield* Tty.Tty
      }),
      Tty.layer,
    )
    const kind = unattended ? null : initFormKind(tty)
    const config = kind === null ? Option.none() : yield* Effect.option(load(noFlags, repo))
    const chosen = Option.match(config, {
      onNone: () => "auto" as const,
      onSome: (value) => value.appearance,
    })
    const mouse = initMouse(
      asking.noMouse === undefined ? { force: false } : { force: false, noMouse: asking.noMouse },
      Option.map(config, (value) => value.mouse),
    )
    const themeOf = (appearance: Appearance) =>
      makeTheme(
        Option.match(config, {
          onNone: () => tuttiSchemeLoaded,
          onSome: (value) => value.scheme,
        }).scheme,
        {
          appearance,
          depth: tty.colourDepth === "truecolor" ? "truecolor" : "256",
          noColor: Option.match(config, {
            onNone: () => false,
            onSome: (value) => value.noColor,
          }),
        },
      )
    // The theme the summary is printed in, once the form is done: the variant the renderer
    // detected, or the one the line form asked in; none without a form.
    const printed: { theme: Theme | null } = { theme: null }
    const ran = yield* Effect.scoped(
      Effect.gen(function* () {
        let form: InitForm | null = null
        if (kind === "renderer") {
          // The form's own renderer, destroyed when this scope closes, before the summary.
          const shell = yield* Effect.option(openRenderer({ chosen, mouse }))
          if (Option.isSome(shell)) {
            const opened = shell.value
            form = yield* openInitForm(opened, themeOf, repo, Date.now, heading)
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                printed.theme = themeOf(opened.appearance.get())
              }),
            )
          }
        }
        if (form === null && kind !== null) {
          // TERM=dumb, or a renderer that couldn't be opened: the line forms.
          const theme = themeOf(
            tty.dumb ? appearanceOf(chosen, null) : yield* outputAppearance(chosen, null),
          )
          printed.theme = theme
          process.stdout.write(`${initHeader(theme, repo, heading)}\n`)
          const input = yield* streamInput(process.stdin)
          form = lineForm({ input, write: (text) => process.stdout.write(text), theme })
        }
        const asked = form
        return yield* Effect.result(
          // Once the questions are answered: SIGINT, SIGTERM and SIGHUP, and Ctrl+C in the
          // renderer, stop it after the step under way rather than interrupt it.
          work(asked, (stop) =>
            Effect.andThen(
              listen(() => stop()),
              asked?.catchStops === undefined ? Effect.void : asked.catchStops(stop),
            ),
          ),
        )
      }),
    )
    const { theme } = printed
    const width = Math.min(process.stdout.columns ?? 80, 100)
    // What the scout cost, where it ran: said however it ends, a cancelled form's included.
    const scouted = scoutCostSteps(yield* asking.organCost.total)
    if (Result.isFailure(ran)) {
      const error = ran.failure
      const ending =
        error instanceof InitStopped
          ? stoppedEnding(error, theme, width, scouted, program)
          : error instanceof InitFailed
            ? failedEnding(error, theme, width, scouted, program)
            : error instanceof FormCancelled
              ? cancelledEnding(scouted, theme, width)
              : null
      if (ending !== null) {
        const said = !(error instanceof FormCancelled) || ending.stdout.length > 0
        if (theme !== null && kind === "renderer" && said) {
          yield* Console.log(initHeader(theme, repo, heading))
        }
        if (ending.stdout.length > 0) yield* Console.log(ending.stdout.join("\n"))
        yield* Console.error(ending.stderr)
        process.exitCode = ending.code
        return error instanceof FormCancelled ? ("cancelled" as const) : undefined
      }
      if (scouted.length > 0) yield* Console.log(printedSteps(scouted, theme, width).join("\n"))
      return yield* initStopped([
        `${program}: ${Predicate.hasProperty(error, "message") ? String(error.message) : String(error)}`,
      ])
    }
    const summary = withScout(ran.success, scouted)
    if (asking.forSpec === true) {
      // A spec run's setup: its steps, which the run then commits; it says what comes next itself.
      yield* Console.log(summary.steps.map((step) => `  ${stepLine(step)}`).join("\n"))
      return
    }
    if (theme === null) {
      yield* Console.log(summaryLines(summary).join("\n"))
      return
    }
    // After the renderer's form, on the main screen: the title the alternate screen took with it.
    if (kind === "renderer") yield* Console.log(initHeader(theme, repo, heading))
    yield* Console.log(`${initSummary(summary, theme, width)}\n`)
  })

/**
 * tutti init in the folder `cwd`: from the main checkout, asking through init's form what the
 * flags don't give (withInitForm); then its summary on the main screen.
 */
const runInit = (
  cwd: string,
  flags: InitFlags,
  spec: { readonly attended: boolean } | null = null,
) =>
  Effect.gen(function* () {
    const located = yield* locate(cwd, "tutti init")
    if (located === null) return
    const { repo, commonDir, branch } = located
    if (flags.update === true) {
      const updated = yield* Effect.result(
        initUpdate({ repo, commonDir, branch, version: pkg.version }).pipe(
          Effect.provide(RunLock.layer),
        ),
      )
      if (Result.isFailure(updated)) {
        return yield* initStopped([`tutti init --update: ${updated.failure.message}`])
      }
      yield* Console.log(updateLines(updated.success).join("\n"))
      return
    }
    const machine = yield* liveMachine
    const claudeConfig = yield* claudeConfigFile
    const { configure, scout, organCost } = yield* scoutIn(repo, cwd)
    const asking: Asking = {
      program: "tutti init",
      heading: initHeading,
      noMouse: flags.noMouse,
      unattended: spec !== null && !spec.attended,
      forSpec: spec !== null,
      organCost,
    }
    return yield* withInitForm(repo, asking, (form, catchStops) =>
      init({
        repo,
        commonDir,
        branch,
        version: pkg.version,
        flags,
        form,
        scout,
        machine,
        configure,
        account: Account.layer,
        claudeConfig,
        linear: { key: process.env[linearKeyVariable], api: LinearApi.live },
        catchStops,
      }).pipe(Effect.provide(RunLock.layer), Effect.provide(Beads.layer({ cwd: repo }))),
    )
  }).pipe(Effect.provide(Git.layer()), Effect.provide(GitWriter.layer))

/**
 * tutti checks in the folder `cwd`: init's Checks step on its own, from the main checkout, asking
 * through init's form what the flags don't give (withInitForm); then its summary.
 */
const runChecks = (cwd: string, flags: ChecksCommandFlags) =>
  Effect.gen(function* () {
    const located = yield* locate(cwd, "tutti checks")
    if (located === null) return
    const { repo, commonDir, branch } = located
    const machine = yield* liveMachine
    const { scout, organCost } = yield* scoutIn(repo, cwd)
    const { noMouse, ...given } = flags
    const asking: Asking = {
      program: "tutti checks",
      heading: checksHeading,
      noMouse,
      unattended: false,
      organCost,
    }
    yield* withInitForm(repo, asking, (form, catchStops) =>
      setChecks({
        repo,
        commonDir,
        branch,
        version: pkg.version,
        flags: given,
        form,
        scout,
        machine,
        catchStops,
      }).pipe(Effect.provide(RunLock.layer), Effect.provide(Beads.layer({ cwd: repo }))),
    )
  }).pipe(Effect.provide(Git.layer()), Effect.provide(GitWriter.layer))

/**
 * What a spec run's setup gives init without a terminal (§ 4.14): its defaults, the verifier on, as
 * nobody is there to have said no, declining what else it offers (CHANGELOG.md merge=union,
 * installing bd), runners that check nothing yet, which the breakdown's environment ticket wires up
 * and the checks gate then checks, and no MCP servers; the run's -c where it gives one.
 */
export const specSetupFlags = (concurrent: number | null): InitFlags => ({
  force: false,
  checkFast: "",
  checkFull: "",
  verifier: true,
  changelogUnion: false,
  installBeads: false,
  linear: false,
  mcp: [],
  ...(concurrent === null ? {} : { concurrent }),
})

/**
 * What a spec run's setup gives init in a terminal (§ 4.14): `tutti init --no-checks`, its form
 * asking the rest; the run's -c where it gives one.
 */
export const specFormFlags = (concurrent: number | null): InitFlags => ({
  force: false,
  noChecks: true,
  ...(concurrent === null ? {} : { concurrent }),
})

/**
 * How a spec run's setup asks, where init's form would be `kind` (initFormKind): in a terminal,
 * specFormFlags, its form asking; without one, specSetupFlags, asking nothing.
 */
export const specInit = (
  kind: "renderer" | "lines" | null,
  concurrent: number | null,
): { readonly attended: boolean; readonly flags: InitFlags } =>
  kind === null
    ? { attended: false, flags: specSetupFlags(concurrent) }
    : { attended: true, flags: specFormFlags(concurrent) }

/**
 * A spec run's setup of a repository init hasn't set up, from `cwd`: in a terminal, init's form as
 * `tutti init --no-checks` puts it (specFormFlags); without one, init with specSetupFlags; its steps
 * printed. Its exit code: 0 where it set the repository up, 130 where the form was cancelled, having
 * changed nothing, else init's, having said why on stderr.
 */
export const setUpForSpec = (cwd: string, concurrent: number | null) =>
  Effect.gen(function* () {
    const tty = yield* Effect.provide(
      Effect.gen(function* () {
        return yield* Tty.Tty
      }),
      Tty.layer,
    )
    const { attended, flags } = specInit(initFormKind(tty), concurrent)
    const before = process.exitCode
    const ended = yield* runInit(cwd, flags, { attended })
    if (ended === "cancelled") {
      process.exitCode = before
      return exitCodes.interrupted
    }
    const code = process.exitCode
    return code !== before && code !== undefined && code !== 0 ? Number(code) : 0
  })

/** `tutti init`, in the folder tutti was started in. */
export const initCommand = Command.make("init", initFlags, (given) =>
  Effect.gen(function* () {
    const flags = readInitFlags(given)
    if (Result.isFailure(flags)) {
      return yield* initStopped(flags.failure.map((problem) => `tutti init: ${problem}`))
    }
    yield* runInit(process.cwd(), flags.success)
  }),
).pipe(
  Command.withDescription(
    "set up Beads and .tutti/ in this repository: bd installed where it is missing, bd init where Beads isn't set up; the worker prompt, the settings (how many tickets run at the same time, the MCP servers workers get, the checks and their time limits), a .gitignore, and the checks' runners (scripts/check-fast.sh and scripts/check-full.sh; one that is there is kept unless its flag is given); CHANGELOG.md merge=union offered; then the login probe's account, billing and permission mode. In a terminal it asks what the flags don't give. Run it from the main checkout, between runs",
  ),
)

/** tutti checks' flags: those of init's Checks step, and --no-mouse. */
export const checksFlags = {
  checkFast: initFlags.checkFast,
  checkFull: initFlags.checkFull,
  checkFastTimeout: initFlags.checkFastTimeout,
  checkFullTimeout: initFlags.checkFullTimeout,
  setup: initFlags.setup,
  noMouse: initFlags.noMouse,
}

/** tutti checks' flags, read: each absent where the command line doesn't give it. */
export type ChecksCommandFlags = ChecksFlags & { readonly noMouse?: boolean }

/** Reads tutti checks' flags as init reads them: their values, or every problem with them. */
export const readChecksFlags = (
  given: {
    readonly [K in keyof typeof checksFlags]: Option.Option<string>
  },
): Result.Result<ChecksCommandFlags, ReadonlyArray<string>> =>
  Result.map(
    readInitFlags({
      ...given,
      concurrent: Option.none(),
      workerModel: Option.none(),
      workerEffort: Option.none(),
      mcp: Option.none(),
      changelogUnion: Option.none(),
      installBeads: Option.none(),
      verifier: Option.none(),
      testWriter: Option.none(),
      prefix: Option.none(),
      noChecks: Option.none(),
      force: false,
    }),
    ({ force: _, ...flags }): ChecksCommandFlags => flags,
  )

/** `tutti checks`, in the folder tutti was started in. */
export const checksCommand = Command.make("checks", checksFlags, (given) =>
  Effect.gen(function* () {
    const flags = readChecksFlags(given)
    if (Result.isFailure(flags)) {
      return yield* initStopped(flags.failure.map((problem) => `tutti checks: ${problem}`))
    }
    yield* runChecks(process.cwd(), flags.success)
  }),
).pipe(
  Command.withDescription(
    "set the project's checks again after tutti init, in init's Checks step: the scout looks for the project's suites, then you use them as they are, create them from scratch with the create-check-suite skill or give one command, and the setup command; it writes scripts/check-fast.sh, scripts/check-full.sh and the checks' settings as one, and files the test work init would. In a terminal it asks what the flags don't give; without one it takes the flags and asks nothing. Run it from the main checkout of a project tutti init set up, between runs",
  ),
)

/**
 * tutti and its subcommands, the main checkout found with `repo`; `tutti plan` reads it with
 * `services`, and `tutti requires` works in the checkout `here` finds, the one it is started in
 * (`repo` without it). A bare `tutti` is `run` with its flags (src/main.ts gives it the run);
 * without one, it prints the version.
 */
export const tuttiWith = <
  E extends { readonly message: string } | string,
  R,
  S,
  R2 = never,
  T = never,
>(
  repo: Effect.Effect<string, E, R>,
  services: (repo: string) => Layer.Layer<Beads | Git | RunLock, never, S>,
  run: (flags: RunFlags) => Effect.Effect<void, never, R2> = () => Console.log(pkg.version),
  here: Effect.Effect<string, E, R> = repo,
  talk: (repo: string) => Talker<T> = noTalk,
) =>
  Command.make("tutti", cliFlags, run).pipe(
    Command.withDescription("runs Claude Code workers on a Beads backlog, one worktree per ticket"),
    Command.withSubcommands([
      initCommand,
      checksCommand,
      answerCommand(repo, services, talk),
      planCommand(repo, services),
      loginCommand(repo),
      coloursCommand(repo),
      requiresCommand(here),
      playbookCommand(repo),
      linearCommand(repo, services),
      updateCommand,
    ]),
  )
