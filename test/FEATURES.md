# tutti's features and their tests

The map the test tickets work from (epic tutti-8iz): each area a user touches, the test files that
cover it, and what has no test yet. Each untested area has a P3 ticket under tutti-8iz, named in
its section.

## The suites

| Suite | Runner | Command | Where it is defined |
|---|---|---|---|
| tsc | both | `bunx tsc --noEmit` | `scripts/check.sh` |
| biome | both | `bunx biome check .` | `scripts/check.sh`, `biome.json` |
| test (unit, UI and whole-run scenarios) | `scripts/check-fast.sh` | `scripts/test.sh` | `scripts/test.ts`; `bun:test`, files `test/**/*.test.ts(x)`, which load the suites `test/*.suite.ts(x)` |
| test, slow (real git, real builds) | `scripts/check-full.sh` | `TUTTI_SLOW=1 scripts/test.sh` | `slow.test` / `slow.describe` from `test/gates.ts` |
| shellcheck | both | the pinned shellcheck on `git ls-files '*.sh' bin/tutti` | `scripts/check.sh`, `scripts/fetch-shellcheck.sh` |
| contract (the real Agent SDK) | neither | `TUTTI_LIVE=1 scripts/test.sh test/contract/` | `live.test` / `live.describe`; run on every SDK bump (spec § 13) |

`scripts/check-fast.sh` runs `scripts/check.sh`; `scripts/check-full.sh` runs it with
`TUTTI_SLOW=1`, so the slow tests too. CI (`.github/workflows/ci.yml`) runs `scripts/check-full.sh`
on Linux and macOS, and builds the host binary with `scripts/build.sh` and checks its `--version`.

How long each takes, at 368899e (2026-10-22, a share of 2 cores, other workers' checks running
beside it):

- `scripts/check-fast.sh`: 117 s, exit 0; 3452 tests in 276 files, 3360 pass, 92 skipped (slow and
  live). tutti-8iz.1 measured 146 s, 155 s and 151 s at de6dd56.
- `scripts/check-full.sh`: 260 s, exit 0; 3426 pass, 26 skipped (the live contract tests).
- `TUTTI_SLOW=1 scripts/test.sh --coverage`: 206 s; 95.0 % of functions, 96.9 % of lines in the
  files the tests load. Bun's coverage counts only code run in the test processes, not in the
  processes they start (`bun src/main.ts`, scripts), so `src/main.ts`, `src/npm.ts`,
  `src/entries/` and `src/native/detectMusl.ts` show as never loaded.

Most of the code is covered at the unit and scenario level (the test layers in `src/testing/`
under `test/harness.ts`). What isn't falls into three kinds: the command line run end to end
through `bun src/main.ts`, the live layers that talk to the machine (a terminal, `ps`, the
notifier, the SDK's probe), and failure branches where git or bd fails part-way. The line numbers
below are the coverage report's uncovered lines at 368899e.

## The command line: `--version`, `--help`, flags and variables

- **Reached by**: `tutti --version`, `tutti <command> --help`, the run flags of spec § 8.2 and their
  `TUTTI_*` variables (the retired `--keep-awake` and `TUTTI_KEEP_AWAKE` among them), the user
  config.
- **Tests**: `smoke.test.ts` (e2e: `bun src/main.ts --version`; a bare `tutti` outside a git
  repository exits 2), `tutti-skill.test.ts` (e2e: each command's `--help` lists the flags the
  skill names), `version.test.ts`, `app-config.test.ts`, `settings.test.ts`, `schemas.test.ts`,
  `keep-awake-default.test.ts` (keeping awake on by default; `keep_awake` in the settings and,
  over it, the user config; `--overnight` keeping awake whatever they say; `--keep-awake` out of
  --help, taken and named in the START block; init, the import and the schemas), `airtight-env.test.ts`,
  `session-env.test.ts` (unit).
- **Untested**: nothing found.

## `tutti init`

- **Reached by**: `tutti init [flags]`, in a terminal (the renderer's form), with `TERM=dumb` (line
  forms) or without a terminal (flags only); `tutti init --update`.
- **Tests**: `init.test.ts`, `init-checks.suite.ts`, `init-beads-install.suite.ts`,
  `init-workers-steps.suite.ts`, `init-chrome-offer.suite.ts`, `init-skill-copy.suite.ts`,
  `init-stop.test.ts` (unit, and e2e slow: SIGINT while it writes), `import.suite.ts`,
  `checks-runners.suite.ts`, `checks-typescript.suite.ts`, `template-versions.test.ts`,
  `scout.test.ts`, `line-forms.test.ts`, `ui-init-form.suite.tsx`, `ui-init-stop.suite.tsx`,
  `form-hint.test.tsx`, `run-lock-init-refusal.suite.ts`, `init-form-questions.suite.ts`,
  `init-command.test.ts` (e2e slow: `bun src/main.ts init` without a terminal, its refusals,
  `--update`, a whole init's summary and `liveMachine` running a fake bd).
- **Untested**: `runInit`'s terminal branches (`src/cli/commands.ts`), which need stdin and stdout a
  terminal: opening the renderer's form or the line forms under `TERM=dumb`, the scout, and the
  summary in the theme's styles, are tested only below the command, not through `bun src/main.ts`.

## `tutti answer`

- **Reached by**: `tutti answer` (lists the open attention requests), `tutti answer --json`,
  `tutti answer <request-id> allow|allow-run|deny [--reason] [--choice] [--confirm]`.
- **Tests**: `attention-files.suite.ts` (the request and answer files, `answer`, `show`),
  `attention-poll.suite.ts`, `run-answers.suite.ts`, `tutti-skill.test.ts` (the `--json` fields),
  `cli-commands.test.ts` (slow: the command through `bun src/main.ts`, its listing, `--json`, an
  answer the run takes or refuses, and each error as the command prints it, one that can't be
  written included).
- **Untested**: nothing found.

## `tutti plan`

- **Reached by**: `tutti plan`, `tutti plan --apply`.
- **Tests**: `plan-command.suite.ts`, `plan-lock-warning.suite.ts`, `plan-stop.suite.ts`,
  `footprint.suite.ts`, `footprint-globs.suite.ts`, `footprint-leave-out.test.ts`,
  `cli-commands.test.ts` (slow: the command through `bun src/main.ts` with a fake bd, the
  proposal, `--apply`, and settings or bd that can't be read; bd taking too long in-process).
- **Untested**: nothing found.

## `tutti login`

- **Reached by**: `tutti login [--claude <path>]`.
- **Tests**: `login.test.ts`, `account.test.ts` (unit; a live test of the probe),
  `login-terminal.test.ts` (`runInTerminal` running a fake claude on the terminal's stdio, and
  one it can't start; the embedded Claude Code's lookup with none installed; `bun src/main.ts
  login` with --claude or TUTTI_CLAUDE naming a fake that fails, each problem a `tutti login:`
  line, exit 1), `probe-options.test.ts`, `probe-settings-contract.test.ts` (live).
- **Untested**: a login that succeeds through the binary, which runs the live probe after it
  (the probe is covered on its own, under the login probe below).

## `tutti colours`

- **Reached by**: `tutti colours [<name>]`; `--colour-scheme`, the scheme files.
- **Tests**: `colours-command.test.ts`, `theme.test.ts`, `theme-appearance.test.ts` (unit:
  `queryAppearance` on fake TTY streams under TestClock, and a scheme file that can't be read),
  `ui-roles.test.tsx`, `start-scheme-notices.suite.ts`, `plain-report-unstyled.test.ts`,
  `tty.test.ts`.
- **Untested**: nothing found.

## `tutti requires`

- **Reached by**: `tutti requires [--no-install] [--markdown|--readme]`; a run's start.
- **Tests**: `requires.test.ts`, `requires-run.suite.ts`, `requires-recheck.suite.ts`,
  `requires-worktree.test.ts`, `cli-commands.test.ts` (slow: the command through
  `bun src/main.ts`, its exit codes, and outside a repository).
- **Untested**: nothing found.

## `tutti update` and the daily release check

- **Reached by**: `tutti update [--check] [--force]`; the notice a run ends with when a newer
  release is out.
- **Tests**: `update.test.ts` (with fake releases and keys, `update-releases.ts`),
  `update-failures.test.ts` (a download over its size limit, a latest release it can't read, an
  archive with no `tutti`, a cache it can't write, `startCheck`), `sign-checksums.test.ts`,
  `release-notes.suite.ts`, `release-run.suite.ts`, `release-workflow.suite.ts`.
- **Untested**: the command's action (`src/cli/commands.ts`'s `updateCommand`), which asks
  GitHub itself (`githubReleases`), so a test of it needs the network.

## A run's start: startup checks, the lock, the start question

- **Reached by**: a bare `tutti` (and `--ticket`, `--feature`, `--plain`; `--yes`, refused).
- **Tests**: `startup.suite.ts` (with the START block's note that keeping awake is off, and of a
  retired flag given), `startup-ticket-scope.suite.ts`, `run-lock.test.ts`,
  `untrusted-checkout.test.ts`, `start.suite.ts`, `run-start-question.suite.ts`,
  `run-start-ending.suite.ts`, `start-question.suite.tsx`, `start-deferred-free.suite.ts`,
  `shared-machine.test.ts`, `shared-runs-title.suite.ts`, `smoke.test.ts` (e2e: outside a repository),
  `run-binary.test.ts` (e2e slow: `bun src/main.ts` inside a repository with a fake bd and Claude
  Code, refused with exit 2 for no `.tutti/`, a dirty main checkout, a detached HEAD, and while
  another run holds the lock), `startup-git-failures.suite.ts` (git not found, its worktrees, branch
  or status unreadable or too slow).
- **Untested**: nothing found.

## The run loop: scheduling, footprints, holds

- **Reached by**: a run (`-c`, `--limit`, `--machine-workers`, `--ticket-limit`); the dashboard's
  tickets table and title line.
- **Tests**: `run.suite.ts`, `harness.suite.ts`, `scenarios-scheduling.test.ts`,
  `scenarios-sessions.test.ts`, `schedule.suite.ts`, `schedule-overlap-ended.suite.ts`,
  `schedule-waiting-window.suite.ts`, `phase.test.ts`, `held-back.suite.ts`, `unready.test.ts`,
  `live-status.test.ts`, `no-ticket-limit.test.ts`, `machine-workers.test.ts`,
  `machine-workers-default.test.ts`, `machine-core-share.test.ts`, `core-share.test.ts`,
  `memory-share.test.ts`,
  `holds-time.test.ts`, `run-footprints.suite.ts`, `run-footprints-worktree.suite.ts`,
  `dispatch-footprint-line.test.ts`, `carry-footprint-line.suite.ts`, `scope-open-followup.test.ts`,
  `predictor-dropped.test.ts`, `state-records.suite.ts`, `store.test.ts`, `run-finish.suite.ts`,
  `end-of-run.test.ts`, `epic-close.suite.ts`, `epic-close-failures.suite.ts`, `asked.suite.ts`,
  `run-end.suite.ts`, `beads-failures.suite.ts`.
- **Untested**: nothing found.

## The environment probe and its hold

- **Reached by**: tickets failing at once like the ones before them (HOLD: ENVIRONMENT).
- **Tests**: `environment.suite.ts`, `environment-second-hold.suite.ts`,
  `waits-for-merge-uncounted.test.ts`, `fix-setup.test.ts`, `environment-probe-ends.suite.ts`.
- **Untested**: the probe's state stream failing AgentGone as it subscribes
  (`src/run/environment.ts`'s `runProbe`), which needs the probe's worker forgotten between its
  start and that subscription; no scenario reaches it.

## Workers: sessions, state, steering, attention, MCP, transcripts, usage limits

- **Reached by**: every ticket a run starts; the worker view; permission requests and questions;
  Ctrl+C and the next run's carry-over.
- **Tests**: `worker-state.suite.ts`, `worker-states.suite.ts`, `worker-options.test.ts`,
  `default-effort.test.ts`, `sessions.test.ts`, `agent-host-live.test.ts` (the live host against
  `test/fixtures/fake-claude`), `agent-host-scripted.test.ts`, `folded-sends.test.ts`,
  `queued-cancel.test.ts`, `sent-messages.test.tsx`, `hook-before-init.test.ts`,
  `compactions.test.ts`, `task-report.test.ts`, `bash-timeouts.test.ts`, `spawn-failure.test.ts`,
  `steer.test.ts`, `carry.suite.ts`, `attention*.test.ts`, `permission-denied.test.ts`,
  `mcp.test.ts`, `chrome.test.ts`, `unused-tools.test.ts`, `transcripts.test.ts`,
  `usage-limit*.test.ts`, `verifier-foreground.suite.ts`, `verifier-rounds.suite.ts`,
  `test-writer.test.ts`,
  `prompt*.test.ts`, `own-check.test.ts`, `worktree-setup.test.ts`, `worktrees.test.ts`,
  `worker-reaper.test.ts`, `process-tree.test.ts`, `account.test.ts`, `organ-billing.suite.ts`,
  `account-probe.test.ts` (the login probe against `test/fixtures/fake-claude`),
  `contract/*.test.ts` (live).
- **Untested**: nothing found.

## Merging: the merge queue, the merge train, checks, hand-backs

- **Reached by**: a ticket's worker closing it: the merge check, the rebase, the fast-forward,
  conflicts handed back, failed checks handed back, the train that checks tickets ahead of their
  turn.
- **Tests**: `merge-queue.suite.ts`, `merge-queue-writes.suite.ts`, `merge-train.test.ts`,
  `merge-train-dashboard.test.ts`, `train-killed-run.suite.ts`, `merge-on-top.suite.ts`,
  `merge-unchanged.suite.ts`, `merge-git-retry.suite.ts`, `merging-slots.test.ts`,
  `scenarios-merge.test.ts`, `settle*.test.ts`, `setup.suite.ts`, `resolution-setup.test.ts`,
  `checks.test.ts`, `check-note.suite.ts`, `check-hand-back-hold.suite.ts`,
  `check-log-guard.suite.ts`, `checkback*.test.ts`, `recheck*.test.ts`, `handback*.test.ts`,
  `unmerged*.test.ts`, `closed-unmerged*.test.ts`, `unchecked-rebase.test.ts`,
  `hand-merged.suite.ts`, `hand-merged-run.suite.ts`, `cleanup-failed.test.ts`, `aside*.test.ts`,
  `flaky.test.ts`, `report-evidence.suite.ts`, `merge-train-git-failures.suite.ts`.
- **Untested**: nothing found.

## The full check

- **Reached by**: the end of a run (`checks.full.command`), its ticket filed when it fails.
- **Tests**: `fullcheck.test.ts`, `fullcheck-end.suite.ts`, `fullcheck-failures.suite.ts`,
  `scenarios-merge.test.ts`.
- **Untested**: nothing found.

## Organs: triage, scout, reviewer, critic, auditor, reflector

- **Reached by**: `--triage`, `--review`, `--organ-model`, `--organ-effort`,
  `TUTTI_ORGAN_PROVIDER=anthropic`; the scout in `tutti init`.
- **Tests**: `organs.test.ts`, `triage.test.ts`, `predictor-dropped.test.ts`, `scout.test.ts`,
  `agent-sdk-language-model.test.ts`, `anthropic-provider.test.ts`,
  `anthropic-language-model.test.ts`, `organ-cost-*.test.ts`, `organ-usage-limit.test.ts`,
  `organ-billing.suite.ts`.
- **Untested**: nothing found.

## The dashboard and the worker view

- **Reached by**: a run in a terminal that draws one: the tickets table, cards, the worker view,
  the composer, forms, the end-of-run box, keys and mouse.
- **Tests**: `ui-*.test.tsx`, `dashboard-beside-current.test.tsx`, `load-line.suite.tsx`,
  `permission-input.test.tsx`, `wind-down-line.test.tsx`, `open-url.test.tsx`,
  `start-question.suite.tsx`, `render.test.tsx`, `run-view.test.ts`, `run-commands.suite.ts`,
  `commands-after-end.test.ts`, `ui-mode-2027.test.ts`, `sanitize.test.ts`,
  `escape-markdown-links.test.ts`, `harness-terminal.suite.ts`.
- **Untested**: nothing found.

## The feature interview

- **Reached by**: `tutti --feature "<request>"`, or New feature at the start question.
- **Tests**: `interview.suite.ts`, `feature.suite.ts`, `feature-binary.test.ts` (`--feature` on a
  terminal, without one, and `--yes`), `feature-start-binary.test.ts` (`--feature` and New
  feature filed through the breakdown's MCP tools, the run's START block naming the epic and the
  request), `feature-retired.suite.ts`, `in-renderer.test.ts`,
  `ui-interview.test.tsx`, `ui-interview-narrow.suite.tsx`, `ui-interview-keys.test.tsx` (the
  view's keys and mouse: PgUp/PgDn and loading older items, ↑↓, Tab and the arrows in a request's
  card, Enter, the number keys, g and G, a click on an entry).
- **Untested**: nothing found.

## Spec runs

- **Reached by**: `tutti --spec <file>` (or an `https://` URL), `--refine`, `--spec-timeout`,
  `--spec-effort`; Spec at the start question.
- **Tests**: `spec-tree.suite.ts` (the answer checked and filed), `spec-run.suite.ts` (the run's
  start with the scripted host: a new spec, unchanged, built, changed, carried on, two root epics,
  no tree), `spec-early.suite.ts` (the run started on the environment ticket), `spec-breakdown.suite.ts`
  (the instructions, the session's options, a refinement filed or left, the time limit),
  `spec-file.test.ts` (slow: the spec read and committed with real git), `spec-startup.suite.ts`,
  `spec-settings.suite.ts`, `spec-scope.suite.ts`, `spec-refine-view.test.tsx`, `spec-wiring.suite.ts`
  (the setup of a repository init hasn't set up, the run scoped, an early start's breakdown that
  fails stopping the run), `spec-url.test.ts` (a spec at a URL: fetched through the HttpClient's
  test layer, a GitHub page as its raw file, a private one through gh, refused, committed with its
  source), `spec-path.suite.ts` (the start question's field read: what was typed, Tab's completions,
  the browser's rows and moves, the file's checks; property tests), `start-question-spec.test.tsx`
  (the Spec option in the renderer: the field, completion and the browser in a fixture folder, each
  refusal, a URL fetched, the refine step, Shift+Tab, cancelling), `start-question-spec-lines.suite.ts`
  (as lines), `run-start-spec.test.tsx` (the line printed, the chosen spec read, exit 2's words, the
  breakdown's organ lines in the renderer).
- **Untested**: `src/main.ts`'s own lines between those pieces (tutti-kkb.58), tried by hand in an
  empty repository, and those taking a spec chosen at the start question (`takeSpec`,
  `breakdownOnScreen`).

## Plain output, the log, the report, notifications

- **Reached by**: `--plain`, a terminal that can't draw the dashboard, `.tutti/run/log`, the
  report at the end of a run, `--notify`, the event stream.
- **Tests**: `run.suite.ts`, `print.test.ts`, `log.suite.ts`, `report.suite.ts`,
  `report-tallies.suite.ts`, `report-out-lazy.suite.ts`, `plain-report-unstyled.test.ts`,
  `notices.test.ts`, `notifier.test.ts`, `run-notifications.test.ts`, `eventstream.suite.ts`,
  `happening-order.test.ts`, `nothing.test.ts`, `live-layers.test.ts` (unit: the live notifier,
  load, clipboard and URL opener against fake commands on the test's PATH, and a fake `/proc`).
- **Untested**: nothing found.

## Quitting, signals and processes

- **Reached by**: Ctrl+C, SIGTERM, SIGHUP, SIGUSR1/2, SIGTSTP; a `kill -9` of tutti.
- **Tests**: `quit.suite.ts`, `suspend-ignored.test.ts`, `usage-limit-quit.test.ts`,
  `exec.test.ts`, `exec-lost-exit.test.ts`, `exec-reaper.test.ts`, `output-cap.test.ts`,
  `keep-awake.test.ts`, `load.suite.ts`, `libc.test.ts`, `run-binary.test.ts` (e2e slow: SIGINT
  during the startup checks, exit 130), `run-binary-quit.test.ts` (e2e slow: SIGINT, SIGTERM or
  SIGHUP to `bun src/main.ts` during a run on a ticket, routed by `runMain` to the run: the worker
  interrupted, its session closed and saved, INTERRUPTED, exit 130).

## Distribution: builds, the install script, npm, releases

- **Reached by**: `scripts/build.sh`, `scripts/install.sh`, the npm package (`bin/tutti`,
  `src/npm.ts`), the release workflow.
- **Tests**: `build-script.test.ts` (slow: it builds the host binary once, runs its `--version`,
  and starts it in a git repository with no login and CLAUDE_CODE_TMPDIR set, whose startup checks
  extract the embedded Claude Code there, reuse the copy on a second start, and remove another
  version's stale copy), `install-script.test.ts`, `install-script-cpu.test.ts`,
  `npm-package.test.ts` (slow), `npm-musl.test.ts` (slow), `npm-license.test.ts`,
  `react-build.test.ts` (slow), `claude-binary.test.ts`, `claude-extract.suite.ts`,
  `release-*.test.ts`, `sign-checksums.test.ts`.
- **Untested**: which path a compiled build's second start reuses its copy by: `extract`'s own
  lookup by the manifest's checksum (`src/agent/claudeBinary.ts`) or `extractFromBunfs`, which
  also reuses a copy already there, only slower; from outside the two look the same.
  `claude-extract.suite.ts` covers the lookup in-process.

## The project's own scripts and docs

- **Reached by**: `scripts/check*.sh`, `scripts/test.sh`, `scripts/check-own.sh`,
  `scripts/fetch-shellcheck.sh`, `docs/`, `skills/tutti`.
- **Tests**: `check-own.test.ts`, `check-verdict.test.ts`, `test-script.suite.ts`,
  `test-memory.suite.ts`,
  `test-tmpdir.suite.ts`, `flaky.test.ts`, `gates.test.ts`, `fetch-shellcheck.test.ts`,
  `user-docs.test.ts`, `skill-install-docs.test.ts`,
  `tutti-skill.test.ts`.
- **Untested**: nothing found.
