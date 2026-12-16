# Project Instructions for AI Agents

This file provides instructions and context for AI coding agents working on this project.

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:1105d646 -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.

## Agent Context Profiles

The managed Beads block is task-tracking guidance, not permission to override repository, user, or orchestrator instructions.

- **Conservative (default)**: Use `bd` for task tracking. Do not run git commits, git pushes, or Dolt remote sync unless explicitly asked. At handoff, report changed files, validation, and suggested next commands.
- **Minimal**: Keep tool instruction files as pointers to `bd prime`; use the same conservative git policy unless active instructions say otherwise.
- **Team-maintainer**: Only when the repository explicitly opts in, agents may close beads, run quality gates, commit, and push as part of session close. A current "do not commit" or "do not push" instruction still wins.

## Session Completion

This protocol applies when ending a Beads implementation workflow. It is subordinate to explicit user, repository, and orchestrator instructions.

1. **File issues for remaining work** - Create beads for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **Handle git/sync by active profile**:
   ```bash
   # Conservative/minimal/default: report status and proposed commands; wait for approval.
   git status

   # Team-maintainer opt-in only, unless current instructions forbid it:
   git pull --rebase
   git push
   git status
   ```
5. **Hand off** - Summarize changes, validation, issue status, and any blocked sync/commit/push step

**Critical rules:**
- Explicit user or orchestrator instructions override this Beads block.
- Do not commit or push without clear authority from the active profile or the current user request.
- If a required sync or push is blocked, stop and report the exact command and error.
<!-- END BEADS INTEGRATION -->


## Build & Test

tutti runs on Bun (>= 1.3.14). The spec is `docs/spec/tutti-spec.md`.

```bash
bun install                 # dependencies, pinned exactly in package.json; bun.lock is committed
bun src/main.ts             # run tutti from the checkout
scripts/check.sh            # the project's check: tsc, biome, the tests, shellcheck
scripts/test.sh             # the tests only (bun test; arguments go to bun test)
scripts/test.sh test/<part>.test.ts   # one test file, while iterating (React's development build)
scripts/test.sh ./test/<part>-<what>.suite.ts   # one of a part's suites alone (note the ./)
TUTTI_SLOW=1 scripts/check.sh  # also the slow suites (real git); scripts/check-full.sh does this
scripts/check-own.sh           # check.sh's steps on what the branch changed, and the tests it touches
TUTTI_LIVE=1 scripts/test.sh   # also the contract tests against the real Agent SDK
```

- `scripts/check-fast.sh` (tutti's merge check, `checks.fast` in `.tutti/settings.json`) runs
  `scripts/check-own.sh` on the ticket's branch rebased onto main, with `TUTTI_OWN_SAME_TREE=1`:
  tsc, biome and shellcheck as the own check runs them, and only the tests the rebased change
  touches, saying how many; `scripts/check.sh` whole when the project's setup changed or there is
  no main. It stands on no pass kept in the worktree but one at the very tree it checks. The gate is
  weaker between full checks: a break only an unselected test would catch reaches main and is found
  by the next full check. `scripts/check-full.sh` is the whole suite, `scripts/check.sh` with
  `TUTTI_SLOW=1`: tutti runs it once at the end of a run, and CI and the release run it.
- `scripts/check-own.sh` is `checks.own` in `.tutti/settings.json`, the check tutti's workers run
  on their own change: tsc, biome and shellcheck on the files changed since main, and the tests
  that changed, use a declaration the change touches or name a changed file outside their imports
  (`scripts/check-own.ts`), and, when any file under src/ changed, those that read the whole of
  src/ through `test/importGraph.ts` (`srcReaders`: the layering test, `test/layers.test.ts`), and,
  on any change, those that read every tracked file (`treeReaders`); a change to the project's
  setup runs `scripts/check.sh` whole.
  `TUTTI_SLOW=1` adds the slow tests, and does all the plain one does: when you want the slow
  suites, run `TUTTI_SLOW=1 scripts/check-own.sh` alone, not after the plain one.
- The tests a change touches are picked by declaration, not by module
  (`scripts/check-own-units.ts`): each changed module's text at the merge base and now, as Bun runs
  it, gives the top-level declarations whose code changed and whether what runs as it loads did. A
  test is touched when its describe and test calls name a changed declaration, through the
  declarations that name it and the imports of it at any depth (a namespace import, a re-export,
  `export *` and a dynamic `import()` too), or when it imports, at any depth, a module whose loading
  changed, or when it names by path, outside its imports, a module the change reaches at all, as a
  test that runs `bun src/main.ts` or a fixture script does. A change to one function of
  `test/harness.ts` runs the tests that call it, not the 258 that import the harness; a comment or a
  type changes no declaration (tsc checks the types). A file that isn't a module, a module deleted
  or one that can't be read so counts as changed whole, every test importing it at any depth, as
  before. On the last 200 commits, of those of one or two modules, 111 of 118 run under half the
  suite rather than 86, the upper quartile of the selection 33% rather than 57% (the median 26%
  rather than 27%); of three or more modules the median is 45% rather than 70%. The gate is weaker
  for it too: of what the module-level rule picked, it leaves out a median 1% of the suite for a
  commit of one or two modules (upper quartile 24%) and 24% for three or more, and it picks a median
  4% and 2% that rule missed (tests that run `src/main.ts` or a fixture script). What it leaves out
  is a test that imports a changed module but names none of what changed, which could catch a break
  only through what a module computes as it loads (a registry filled at load), code reached by a
  computed name, or a script run by a path it computes.
- A pass of `scripts/check-own.sh` stands for the next run in the same worktree: it keeps, under the
  worktree's git dir, the tree it ran on (uncommitted and untracked files included), its mode and
  the tests that passed, and the next run leaves out those of them that nothing changed since that
  tree touches, saying `check-own: 212 test files passed at <tree> and nothing since touches them;
  running 14.` A setup change since the pass runs the whole selection; a `TUTTI_SLOW=1` pass stands
  for a plain run, and a plain pass for a `TUTTI_SLOW=1` run only in the test files with no slow
  gate (no `slow.` call of `test/gates.ts`' `slow`, no `TUTTI_SLOW`, nor an import of a module with
  one), saying `… with no slow test passed at <tree> in a plain run …`. A run whose tests failed
  keeps the test files whose tests all passed in it (`scripts/test.ts` writes them down from its
  JUnit report) and the earlier pass's it left out, so the next run reruns the failed files and
  what changed since; any other failure (tsc, biome, shellcheck) forgets every pass kept. tsc,
  biome and shellcheck run as ever.
- Run tests through `scripts/test.sh`, not a bare `bun test`: `bunfig.toml` defines `NODE_ENV` as
  `"production"` for React's production build (spec § 3.1), and `scripts/test.sh` defines `"test"`
  over it, which `@opentui/react/test-utils` needs.
- `scripts/test.sh` runs nothing on a `node_modules` behind `bun.lock` (`scripts/check-deps.ts`): it
  names the packages installed at another version; run `bun install --frozen-lockfile`.
- `scripts/test.sh` reruns each failed test once by name and prints `FLAKY: <file> <test>` for one
  that passes on its rerun; a flaky test doesn't fail the check.
- `scripts/test.sh` runs the test files in parallel (`bun test --parallel`), in as many worker
  processes as the run's share of the cores (`TUTTI_CORES`), or half the machine's cores; no more
  than the files named. Each file runs in a fresh global, so a test can't rely on another file's
  leftovers. `TUTTI_TEST_PARALLEL=1` runs them in one process. A test's time limit is 15 s where
  its file sets none, as the files running side by side load the machine.
- The processes are no more than the run's share of the memory holds, either: the current share in
  `TUTTI_SHARE_FILE`, else `TUTTI_MEMORY_MB`, else, outside tutti, the memory free now less 2 GB;
  at what one test process takes, learned from the peaks in `.cache/test-memory.json` in the main
  checkout of runs of its kind, plain or `TUTTI_SLOW=1` (1.5 GB until there is one), less what the
  processes' tests start (a compile, a tutti), kept once for the run and learned the same way. The
  first line says the choice: `scripts/test.sh: 3 processes (cores 5, memory 4.6 GB at ~1.5 GB
  each)`, `… memory 4.6 GB less ~2.5 GB for what the tests start, at ~0.6 GB each)`. A run that
  met memory pressure at `warn` reruns its failures, and holds the next 10 minutes' runs, to one
  fewer. CI's and the release's checks set `TUTTI_MEMORY_MB` to the runner's whole memory beside
  `TUTTI_TEST_PARALLEL`, as it runs nothing else: at the 1.5 GB default a fresh runner's memory
  free less 2 GB held macos-latest's 3 cores to one process (`test/workflow-every-core.test.ts`).
- On macOS, a run killed outright can leave `bun test --parallel`'s workers spinning, each in a
  process group of its own (on Linux, Bun has the kernel kill them with it): `scripts/test.sh`
  kills, as it starts, the test workers of runs whose process has gone (their `TMPDIR` names the
  run's folder), and prints `scripts/test.sh: killed N test workers left by an earlier run (pid P)`.
- The contract tests against the real Agent SDK, `test/contract/sdk.test.ts`, run only with
  `TUTTI_LIVE=1` (`TUTTI_LIVE=1 scripts/test.sh test/contract/sdk.test.ts`), with the SDK's embedded
  Claude Code and this machine's Claude login. They spend a few cents of real model turns. Run them
  on every SDK bump (§ 13). Usage limits can't be reached on demand: `test/fixtures/usage-limit/`
  holds their messages.
- The contract tests against a real Linear team, `test/contract/linear.test.ts`, run only with
  `TUTTI_LIVE_LINEAR=1` and `LINEAR_API_KEY` in the environment
  (`TUTTI_LIVE_LINEAR=1 TUTTI_TEST_LINEAR_TEAM=NOE scripts/test.sh test/contract/linear.test.ts`),
  with the machine's bd in a scratch Beads database. They file throwaway issues in the team and
  delete them for good. Run them on every bd bump (§ 13, `docs/linear.md`).
- shellcheck is a pinned release fetched into `.cache/shellcheck/` (git-ignored) and checked against
  its sha256. Offline, the check says so and skips it.

## Architecture Overview

_Add a brief overview of your project architecture_

## Conventions & Patterns

- **Layout** follows the spec's Appendix B, in layers that import values from their own layer and
  those below, never from one above (`test/layers.test.ts` checks it, with its few exceptions and
  their reasons): `src/text` (the text helpers every layer uses; it imports nothing from the other
  areas of `src/`), `src/core` (the Log and AppConfig services, the clock, `answerWith`, the
  environment of what tutti starts and a check's share of the machine; it imports values only from
  `src/text`, `src/native` and Effect) and `src/native`; then `src/project`; `src/services`;
  `src/agent`; `src/organs`; `src/run`; `src/ui`, `src/print`, `src/answer`, `src/plan`,
  `src/init` and `src/update`; `src/cli` (with `src/cli/start/`, the steps of a bare `tutti`'s
  run, in the order `runFrom` lists them); `src/main.ts` is the entry point, run with
  `BunRuntime.runMain`. `src/testing` holds the services' test layers, outside the layers.
- **Effect services.** Each service is a `Context.Service` with a live layer next to it and a test
  layer under `src/testing/`, one file per service. Tests and whole-run scenarios use the test layers.
- **Errors** are tagged errors defined with `Schema.TaggedError`, not thrown exceptions.
- **External commands** go through `effect/process` (`ChildProcess`), never `Bun.spawn` directly in
  `src/`.
- **Tests** are in `test/<part>.test.ts`, with `bun:test`. Mark slow tests (real git) with
  `slow.test` / `slow.describe` from `test/gates.ts`, and contract tests against the real Agent SDK
  with `live.test` / `live.describe`. A test file starts in a fresh global, about 0.15 s of loading
  before its first test here and 0.3-0.5 s on CI, so a part's small suites are modules,
  `test/<part>*.suite.ts(x)`, that only the part's test file imports (`test/<part>.test.ts`, or
  `test/<part>-suites.test.ts` where another test file has that name): they share its start, and
  check-own picks it when a change reaches any of them. A file stays a test file of its own when it
  sets a time limit (`setDefaultTimeout`) or a hook at its top level, which would hold for every
  suite of the file, has a slow gate (check-own's passes tell slow files apart), changes the
  process's globals (`process.env`, `spyOn`, `setSystemTime`), takes over a second, or is a test
  check-own picks on any change (`test/check-own-tree-readers.test.ts`), which would bring its
  part's suites to every merge check. A part's suites are merged only where the full check's saving
  beats what the merge checks lose (tutti-qw6e, which merged 404 files into 74 and has the figures
  in its notes). A new test may start as a file of its own. A behaviour change's tests are written
  from its ticket's acceptance criteria before the code, by the test-writer subagent
  (`.claude/agents/test-writer.md`) where a session has it. An expected value never comes from the
  code under change, neither from running it nor from reading it. An existing expectation changes
  only where a criterion says the behaviour changes.
- **Tests' environment.** `scripts/test.sh` gives the suites a PATH without claude, bd, brew, tmux,
  herdr or cmux, none of the terminal's or a Claude Code session's variables, and `TUTTI_NOTIFY=0`,
  so no tutti a test spawns shows a desktop notification. Tests read it
  through `test/env.ts` (`testEnv`, `which`, `machineWhich` for a real tool on purpose,
  `withVariable`); Biome fails `process.env` and `Bun.which` elsewhere in `test/` but the live
  tests in `test/contract/` and the fixtures.
- **Property tests** use `fast-check`, for every function that reads text a model, worker or ticket
  author wrote.
- **Style** is Biome's (`bunx biome check --write .`): no semicolons, double quotes, 100 columns.
  TypeScript is `strict` with `exactOptionalPropertyTypes`.
- **Changelog.** Add entries to `CHANGELOG.md` under Unreleased as new lines; don't reword or move
  others (`CHANGELOG.md merge=union`).

## Effect

Effect's guide and source for the installed version are in `node_modules/effect`: `AGENTS.md`
(its links are relative to that folder), `ai-docs/` and `src/`. `node_modules/@effect/platform-bun`
and `node_modules/@effect/ai-anthropic` have the same. Read them before using an Effect API this
code doesn't use yet, not the web or another copy of Effect, whose version may differ. Where the
guide and this project differ, the project wins: tests use `bun:test`, not `@effect/vitest`, and
code reads like the code around it.
