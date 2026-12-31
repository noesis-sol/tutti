# Setting up

Installing and updating tutti, logging in, setting a project up with `tutti init`, the checks, the
settings and your own config. Back to the [README](../README.md).

## Installing

```
curl -fsSL https://github.com/noesis-sol/tutti/releases/latest/download/install.sh | sh
```

[The install script](../scripts/install.sh) installs the latest release: one binary with its own
Claude Code embedded, for macOS or Linux, arm64 or x64. It needs `curl` or `wget`, and `tar`.

- **Where.** In `~/.local/bin`, made where it doesn't exist, or the folder `TUTTI_INSTALL_DIR`
  names. Never `/usr/local/bin` unless you name it: Homebrew owns it on many Macs. It never calls
  `sudo`; to install where only root can write:
  `curl -fsSL https://github.com/noesis-sol/tutti/releases/latest/download/install.sh | sudo TUTTI_INSTALL_DIR=/usr/local/bin sh`.
  It says so when the folder isn't on your `PATH`, with the line that adds it for your shell, or
  when another `tutti` comes before it there.
- **Which script.** Each release carries the install script it was made with, so the address
  above runs the latest release's script, not the one on `main`; a release's own is at
  `https://github.com/noesis-sol/tutti/releases/download/<tag>/install.sh`.
- **What it checks.** It downloads the release's `checksums.txt` and its signature,
  `checksums.txt.sig`, and verifies the signature with the release key built into the script, where
  an OpenSSL 3 is installed. macOS's own `openssl` is LibreSSL, which can't verify the signature:
  the script then says so and goes on (`brew install openssl@3` provides one). Either way it checks
  the archive's SHA-256 against `checksums.txt`, and checks that the new binary runs and names the
  release (`tutti --version`) before it puts it in place. Nothing is installed when a check fails.
- **musl.** On Linux it installs the musl build on a musl system, such as Alpine, and the glibc
  build otherwise, as `ldd --version` (or else the musl loader) tells. A musl build needs
  `libstdc++` and `libgcc`: `apk add libstdc++ libgcc` on a bare Alpine.
- **AVX2.** On x64 it needs a CPU with AVX2 (Intel Haswell, 2013, or AMD Excavator, 2015, or
  later), as the Claude Code tutti embeds does: without it the script stops before downloading
  anything. It reads `/proc/cpuinfo` on Linux and `sysctl hw.optional.avx2_0` on macOS; where it
  can't tell, it says so and installs all the same.
- **Rosetta.** In a shell under Rosetta on Apple Silicon (an x64 Terminal or shell, whose
  `uname -m` says `x86_64`), it installs the arm64 build, which runs natively, and says so.

| Variable | |
|---|---|
| `TUTTI_VERSION` | the release to install, such as `v0.9.0`; the latest when unset |
| `TUTTI_INSTALL_DIR` | the folder to install in, made where it doesn't exist; `~/.local/bin` when unset |
| `TUTTI_LIBC` | `musl` or `glibc`: the Linux build to install, whatever the system says |

The releases are archives on GitHub Releases, `tutti_<version>_<os>_<arch>.tar.gz` for `darwin` or
`linux` and `arm64` or `x64`, plus `tutti_<version>_linux_<arch>_musl.tar.gz`, each with the
README, the licence, the changelog and the third-party notices. Their build provenance is attested.

The npm package is for development and agents, not the recommended install: see the
[README](../README.md#npm-for-development-and-agents).

### Updating

```
tutti update
```

`tutti update` replaces the running binary with the latest release's for its own build: a musl build
with the musl archive, a glibc build with the glibc one (moving from one to the other is a reinstall
with the script). It verifies the signature of `checksums.txt` with the release keys built into tutti
before it trusts a sum, then the archive's SHA-256, then that the new binary runs, and only then
renames it over the old one. A run going meanwhile keeps the old build.

- `tutti update --check` changes nothing: it says whether a newer release is out, and exits 1 when
  one is.
- A build from a clone (`scripts/build.sh`) is replaced only with `--force`, which also replaces a
  build newer than the latest release. tutti run from source (`bun src/main.ts`) is never replaced.
- The npm package is never replaced either: its package manager updates it. `tutti update` and
  `--check` say so, naming `bunx @noesis-sol/tutti@latest` and `bun add @noesis-sol/tutti@latest`.
- Where the binary's folder is root's, run `sudo tutti update`.
- Exit codes: 0 updated or nothing to do, 1 a newer release is out (`--check`), 2 refused, 4 the
  update failed, the old binary unchanged.

A release build, not the npm package, checks for a newer release once a day as a run starts, and says so after the run:
`tutti v0.2.0 is available (you have v0.1.0): tutti update`. `TUTTI_NO_UPDATE_CHECK=1` turns that
off.

`tutti --version` says which you have: `tutti v0.9.0`, and for a build from a clone its commit's
12-character hash, `tutti v0.9.0 0123456789ab`, with `+dirty` when the tree had changes.

### What tutti needs

`git`, `bd` ([Beads](https://github.com/gastownhall/beads), which `tutti init` can install) and a
Claude login. Claude Code itself is embedded in the binary: tutti copies it out once per version, into
`claude-<uid>/` in the temporary folder (`/tmp` on macOS; `CLAUDE_CODE_TMPDIR` chooses another), and
removes the copies of other versions once they have gone unused for a day.

Workers can run with another Claude Code instead, such as the one you have installed:
`tutti --claude <path>` (or `TUTTI_CLAUDE`). tutti warns when its version is outside the range it
supports, and runs it all the same.

## Login and billing

Workers and organs run on your Claude login, the one `claude` uses:

```
tutti login
```

`tutti login` runs the embedded Claude Code's own login (`claude auth login`, the claude.ai login): it
opens the browser, prints the URL in case it didn't open, and waits for the code to be pasted. Then it
says which account and billing workers get:

```
account: you@example.com, Example Ltd, max
billing: subscription
```

`claude /login`, in a Claude Code session, is the same login.

Every run checks the login first, with a session that costs no model turn. Without one, it stops:
`Not logged in to Claude: run claude /login, or tutti login`. The same check stops a run when:

- a Claude Code settings file doesn't parse, since Claude Code then skips the file and the permission
  rules in it: `Claude Code skips a settings file it can't read, and the permission rules in it: …`;
- Claude Code ignores the project's `permissions.allow` rules because the main checkout was never
  trusted: `Claude Code ignores the permissions.allow rules in <file>: <checkout> isn't trusted. Run
  claude once in <checkout> and accept the trust dialog, or run tutti init to mark it trusted.`

**The API key.** `ANTHROPIC_API_KEY` in the environment outranks the subscription login and would bill
the API without a word, so:

- With a subscription login and the key both there, tutti keeps the key from workers and organs. The
  run's `START` block says
  `billing: subscription (ANTHROPIC_API_KEY is set but not used; --billing api uses it)`.
- `--billing api` (or `TUTTI_BILLING=api`, or `"billing": "api"` in the
  [user config](#the-user-config)) keeps the key, and the API bills workers and organs.
- With the key and no subscription login, the key is used: `billing: API key`.
- A login Claude Code finds elsewhere (an API key helper, a cloud provider) is named as it is:
  `billing: <source>`.
- A worker that would bill an API key Claude Code finds in its own settings, on a subscription run,
  is stopped, saying where the key came from.

`TUTTI_ORGAN_PROVIDER=anthropic` bills organs to the key whatever bills workers (see
[Organs on an API key](organs.md#organs-on-an-api-key)), and `START` says so.

A compiled tutti doesn't read the `.env` file or `bunfig.toml` of the folder it runs in, so a
project's `ANTHROPIC_API_KEY` in `.env` doesn't reach tutti or its workers.

## Setting a project up

In the project's repository, from its main checkout, between runs:

```
tutti init
```

`tutti init` sets up Beads where it isn't, writes `.tutti/` and the project's two checks, and ends by
checking the login. In a terminal it asks in two steps, **Workers** and **Checks**, one screen each,
and writes nothing until the last is answered; the flags below answer its questions in advance.
Without a terminal it asks nothing, using the flags and what is there. Run again, it keeps what is
there unless a flag changes it.

It writes:

```
.tutti/settings.json             committed: the project's settings
.tutti/worker-prompt.md          committed: the worker prompt, from the built-in template
.tutti/.gitignore                committed: ignores the log, the reports and the run's files
scripts/check-fast.sh            committed: the merge check, run on every ticket before it merges
scripts/check-full.sh            committed: every check, run once at the end of a run
.claude/agents/verifier.md       committed, if you choose it: the verifier
.claude/agents/test-writer.md    committed, if you choose it: the test writer
.gitattributes                   committed, if you choose it: CHANGELOG.md merge=union
README.md                        committed, where there is one: its section on what to install
```

Commit them afterwards: a ticket's worktree has only what is committed. A run doesn't start while
a check's script is not committed on the base, and warns while the settings or the worker prompt
are untracked ([Running](running.md)). `init` ends with a summary
of what it did and what is left (`✗` for what is missing), a **Next** box, and
`♪ tutti is ready.` or `♪ Almost ready: fix what's missing above.`

It refuses, with exit code 2 and nothing changed, in a linked worktree (`<path> is a linked worktree.
Run this from the main checkout.`), and while a run holds the repository's lock: what it changes
would stop that run. It holds the lock itself while it writes, so no run starts meanwhile. `Esc` or
`Ctrl+C` cancels: `Cancelled; nothing was changed.`

With `TERM=dumb`, or a terminal with fewer than 256 colours, it asks the same questions as numbered
lines; `Ctrl+D` cancels.

### Workers

- **Install Beads?** Where `bd` isn't found: with Homebrew where `brew` is installed, else with the
  Beads install script. Where Beads isn't set up in the repository, `init` runs `bd init` (refusing
  while you have changes staged, which `bd init` would commit).
- **Tickets to run at the same time**: 1 (one at a time, the safest), 2, 3 or 4, or **Custom…**, a
  number up to 16 typed in. It starts on the current setting, on Custom… above 4. Each worker takes
  about 1 GiB of memory, which `init` says for more than one.
- **Workers' model**: the model every worker runs on, **Opus** first and selected, then **Fable**,
  **Sonnet** and **Haiku**, and **Claude Code's default**. `init` writes the family's alias
  (`"model": "opus"`), not a dated model ID, so the setting follows the series as Claude Code
  updates; Claude Code's default writes `"model": null`, which leaves the choice to each machine's
  Claude Code settings. **Workers' effort** is asked beside it, from `low` to `max`, `high`
  selected. Both are written as `workers.model` and `workers.effort`, one setting for all workers;
  `--worker-model` and `--worker-effort` override them for a run. A settings file that already
  names a model or an effort, even `null`, keeps its own and isn't asked, as is one an import from
  orchestra brings. Without a terminal `init` writes `opus` and `high` where they aren't named, and
  its summary says so.
- **MCP servers workers get**, from those defined for this project on your machine (see
  [MCP servers](workers.md#mcp-servers)).
- **Merge CHANGELOG.md by union?** Where the project keeps a `CHANGELOG.md`: tickets that each add a
  changelog entry at the same spot conflict, and `CHANGELOG.md merge=union` in `.gitattributes` has
  git keep both sides' lines.
- **Sync tickets with Linear?**, No selected: whether issues filed in a Linear team become tickets,
  tutti writing their status back (see [The linear block](#the-linear-block)). It is asked whether or
  not `LINEAR_API_KEY` is in the environment. No writes nothing and asks nothing more. Yes, with the
  key, takes the setup's steps there, as `tutti linear setup` does: the team, from those the key
  reaches, the state a status takes where the team has more than one of its type, and the mapping
  to confirm; once Beads and the settings are written, `init` sets bd's `linear.*` configuration
  and writes the `linear` block. Yes without the key says where to create one and how to export it,
  writes nothing of the sync, and `init` goes on: `tutti linear setup` turns it on later. A setup
  that fails says why and leaves the sync off, `init` going on too. A project whose settings hold
  the block already isn't asked, and the block is kept. Without a terminal it isn't asked, the sync
  is left off, and the summary says so.

### Checks

- **The project's checks.** The [scout](organs.md#the-scout) looks through the repository for its
  test suites, lints, type checks and builds, for up to 5 minutes (`Esc` skips it). Then:
  - **Use them as they are**: tick the suites that run on every merge (`check-fast`) and those that
    run at the end of a run (`check-full`). `init` can also file tickets for the areas no suite
    tests.
  - **Create from scratch with the create-check-suite skill**: the runners check nothing yet, and
    `init` files tickets, labelled `tutti-tests`, for a worker to set up the project's tests with the
    skill (which it writes to `.claude/skills/create-check-suite/`).
  - **Manual**: the one command `scripts/check-fast.sh` runs.
  - **Not yet: leave them empty**: the checks are left for later, as `--no-checks` leaves them: a
    runner that is missing is written checking nothing, one there is kept as it is, and no ticket
    is filed.

  The ticket that sets the tests up (from scratch) or gets the runners passing (with the suites
  found) is labelled `tutti-tests` and `solo`: every merge runs `scripts/check-fast.sh`, so the
  next run starts it first, ahead of every other ticket whatever their priority, and nothing else
  beside it, saying `<id> sets the project's checks up: it runs first, alone` under its dispatch
  line. The tickets for the untested areas, `tutti-tests` but not `solo`, take their turn by
  priority.

  Where it files the test work, `init` lists the features map the skill writes (`test/FEATURES.md`,
  or where the project has it) in the settings' `queue.shared_files`, as nearly every ticket keeps
  it current: two tickets touching only it start side by side unwarned. It lists a map already there too, while
  the settings name no shared files.
  A runner already there that differs from the choice is kept unless you say to replace it.
  With the suites found, the worker prompt `init` writes lists each suite with how to run it on part
  of the project, as the scout found it (`go test ./<package>/...`, `bun test <files>`), or whole
  where its tool can't: workers check their own change with those and leave the whole suite to the
  merge check.
- **Setup command**, where the project has a lockfile at its top: the command that installs the
  dependencies in a ticket's worktree before its check, when a rebase changes a dependency file
  (`npm ci`, `bun install --frozen-lockfile`, `uv sync`, …). See [The checks](#the-checks).
- **Ticket prefix**: Beads ticket IDs read `<prefix>-<hash>`. A new Beads takes it; an existing one
  has its tickets renamed to it (`bd rename-prefix`), after asking, and not while tickets have work
  under way.
- **Add a verification step for workers?** See [The verifier](#the-verifier).
- **Have a separate agent write each ticket's tests from its criteria?** Offered as yes. See
  [The test writer](#the-test-writer).

### The flags

| Flag | Answers |
|---|---|
| `--check-fast "<command>"` (`--check`) | the command `scripts/check-fast.sh` runs; `""` for a check that passes at once. Skips the scout |
| `--check-full "<command>"` | the slower suites' command, which `scripts/check-full.sh` runs after `check-fast.sh`; `""` for none |
| `--no-checks` | leave the checks for later, for a project with no code yet: no scout and no check question (the setup command, the ticket prefix, the verifier and the test writer are still asked). A runner that is missing is written checking nothing; one there is kept as it is; no test work is filed. Not with `--check-fast` or `--check-full`. Set the checks later with [`tutti checks`](#setting-the-checks-again-tutti-checks) |
| `--check-fast-timeout 30m` (`--check-timeout`) | how long the merge check may run on a ticket |
| `--check-full-timeout 60m` | how long the full check may run |
| `--setup "<command>"` | the setup command; `""` for none |
| `-c N`, `--concurrent N` | tickets at the same time, 1 to 16 |
| `--worker-model <model>` | the model every worker uses: a family's alias (`opus`, `fable`, `sonnet`, `haiku`) or a model's ID; `""` for Claude Code's default. Replaces one the settings name |
| `--worker-effort <level>` | the effort every worker runs at: `low`, `medium`, `high`, `xhigh` or `max`. Replaces one the settings name |
| `--mcp a,b` | the MCP servers workers get, by name; `""` for none |
| `--changelog-union[=false]` | add `CHANGELOG.md merge=union` to `.gitattributes`, or not |
| `--install-beads[=false]` | install Beads where it is missing, or not |
| `--verifier[=false]` | write the verifier, or not |
| `--test-writer[=false]` | write the test writer, or not |
| `--linear <team>`, `--linear=false` | sync tickets with this Linear team, by its key (`NOE`), as `tutti linear setup --team` does, each state the first of its type; or not, a block the settings hold kept |
| `--prefix <name>` | the ticket prefix: lowercase letters, digits and hyphens, starting with a letter |
| `--no-mouse` | leave the mouse to the terminal, for its own selection; the form takes keys only. Else the form takes clicks on its buttons and options, unless `"mouse": false` is in the [user config](#the-user-config) |
| `--force` | replace `.tutti/worker-prompt.md` with the built-in template |
| `--update` | take the changes to tutti's templates into the worker prompt, the verifier, the test writer and the create-check-suite skill, and nothing else; [Keeping them up to date](#keeping-the-worker-prompt-and-the-verifier-up-to-date) |

### Setting the checks again: `tutti checks`

`tutti checks` is init's Checks step on its own, for a project `tutti init` has set up: one set up
with no checks yet (`--no-checks`, or *Not yet: leave them empty*), or whose checks have changed.
Run it from the main checkout, between runs. It asks what init's Checks step asks, in the same form:
the scout, **The project's checks** and its checklists, **Also file tickets for untested areas?**,
whether to replace a runner that is there and differs, then the **Setup command** where `init`
would ask it; not the ticket prefix, the verifier or the test writer. It writes the runners, the create-check-suite
skill where test work needs it, and the checks' settings (`checks.fast`, `checks.full`,
`checks.setup`) together, so that a failure or `Esc` leaves the project as it was; files the test
work `init` would; and ends with `init`'s summary: what changed, and the files to commit. A
`scripts/check-full.sh` that runs nothing is written again to run `scripts/check-fast.sh` where the
checks chosen give that something to check, so the full check isn't left checking nothing.

`--check-fast`, `--check-full`, `--check-fast-timeout`, `--check-full-timeout` and `--setup` answer
as `init`'s do, and `--no-mouse` too. Without a terminal it asks nothing and takes the flags; with
none of them, it says what it needs and exits 2. It refuses in a linked worktree, while a run holds
the repository, and in a project `tutti init` hasn't set up.

```sh
tutti checks                                   # the Checks step, in a terminal
tutti checks --check-fast "npm test" --check-full "npx playwright test"
```

### Trusting the main checkout

Claude Code ignores a project's `permissions.allow` rules in a folder you haven't trusted (its
folder-trust dialog, never accepted there), and workers would ask, or leave to auto mode, what the
project allows. When the login check finds that, `init` explains it and asks
`Mark <checkout> trusted?`: yes sets `projects["<checkout>"].hasTrustDialogAccepted: true` in your
`~/.claude.json` (or `$CLAUDE_CONFIG_DIR/.claude.json`), changing that key alone, then checks again.
Declined, the other fix is to run `claude` once in the main checkout and accept the dialog.

### The login, in the summary

`init` ends with the login check a run does: the account, the billing and the permission mode
workers get, as the run's `START` block says them, or what is missing. Then it checks the project's
[requires list](#the-requires-list) as a run's start does, installing what it can: a line for each
entry, `✗` with what to do for one still missing.

### From orchestra

In a project with `.orchestra/` and no `.tutti/`, `init` first offers to import orchestra's settings
and worker prompt. It imports the checks and their time limits, the setup command and its files,
`concurrent`, `keep_awake`, `ticket_limit`, `mcp_servers`, the worker and organ effort,
`exclude_types`, `footprint`, `resolve_conflicts`, `resolve_timeout`, `check_hand_backs`,
`merge_train`, `environment_hold` and the `requires` list, and names what it can't import
(`terminal`: tutti has no terminals). The worker prompt is copied with your
changes, and the summary lists, line by line, what it still needs for tutti: `.tutti/` for
`.orchestra/`, `tutti/` branches for `wt/`, no tabs, and the like. `.orchestra/` is left as it is.

orchestra gives workers every MCP server Claude Code finds when `mcp_servers` isn't set; tutti gives
them none, and the summary says so.

## The checks

`tutti` runs two checks, both ordinary shell scripts that `init` writes and the project owns:

- **`scripts/check-fast.sh`**, the merge check: run on each finished ticket before it merges,
  rebased onto what merged meanwhile, or on top of the base already. Keep it to what runs in a few minutes, as every merge waits for it.
- **`scripts/check-full.sh`**: `scripts/check-fast.sh`, then the suites too slow or too demanding for
  every merge. tutti runs it once, after a run that ended by itself and merged something (see
  [The full check](running.md#the-full-check)).

Each is one command per suite, run from the repository's root:

```sh
#!/bin/sh
# scripts/check-fast.sh: tutti's merge check, run on every ticket before it merges.
set -e
cd "$(dirname "$0")/.."

# unit, from package.json:12
printf '%s\n' 'SUITE: unit'
(
bun test
)
```

- **`SUITE: <name>`** is printed as each suite starts. When the full check fails, the last such line
  names the suite that failed, and the ticket tutti files is about it.
- **`FLAKY: <test>`**, printed by a suite that reran a failed test and passed when the rerun did,
  lets the ticket merge with a warning naming it.
- **`PROGRESS: <done>/<total>`**, printed by a suite as it goes, in whatever it counts (test files,
  packages, cases), fills a bar on the dashboard while the check runs, the count beside it. tutti
  keeps the latest line of the suite running and forgets it at the next `SUITE:` line; a line that
  isn't two whole numbers, done no more than total, is an ordinary line of the output. It is
  optional: a suite that prints none fills the bar by the time it has run against the median of
  that check's recent passes, marked as an estimate (`≈`), and a check with no pass to go by yet
  shows no bar. Without a dashboard, a line says each check's count every minute instead.
  A worker's own run of a check fills a bar on its card too: tutti names a file in its worktree's
  `.tutti/run/` in `TUTTI_PROGRESS_FILE`, and the runners `tutti init` writes copy the `SUITE:` and
  `PROGRESS:` lines they print on stdout there as well, when it is set (the lines at the top of
  each runner, before `set -e`); a command that copies none has the estimate from its last runs
  alone. A runner written before has no such lines: copy them from a new `tutti init`'s, or have
  the runner append its `SUITE:` and `PROGRESS:` lines to `"$TUTTI_PROGRESS_FILE"` itself. A test
  runner that prints no count can be given one: vitest, for one, with a reporter whose
  `onTestModuleEnd` prints `PROGRESS: <done>/<total>` over the test files it collected.
- **`lock <name>` and `unlock`**, around a suite, have it take turns with the same suite in other
  worktrees, for a suite that can't run twice at once (a fixed port, a shared database).

To add a suite, add its lines to the runner. The runners orchestra wrote work as they are.

**Time limits.** The merge check is stopped after 30 minutes, `"checks": { "fast": { "timeout" } }`,
and the ticket set aside; the full check after 60, `"checks": { "full": { "timeout" } }`.
`--check-timeout` and `--check-full-timeout` change them for a run. Set them to a few times the
check's usual running time.

**The setup command.** With `"checks": { "setup": { "command": "npm ci" } }`, tutti runs it in each
new worktree before its worker starts there, within the merge check's time limit, so workers start
with the dependencies installed, and their first message says how they were installed:
`<id>: running 'npm ci' in its new worktree before its worker starts`. It runs again in a worktree an
earlier attempt left when the last setup there failed or didn't finish (a quit cut it short), and
when the branch has changed a file `"files"` names since it was last set up in the run.

A setup that fails there isn't the ticket's fault: no worker starts (`SETUP_FAILED: 'npm ci' fails in
<worktree> for <id>; the whole output is in <worktree>/.tutti/run/setup.log`), and the ticket goes back
in the queue, open, its worktree kept, until a ticket merges, which may bring what the setup needs, or
a probe ends a hold for the environment. Setups failing ticket after ticket hold the run for the
environment, as workers failing at once do. A run that ends with tickets still waiting on their setup
names them: `SETUP_WAITS: <id> waits on the setup that failed in its worktree (the whole output is in
…); fix the setup, then run again`.

A finished ticket's worktree has the dependencies set up for its code as it closed the ticket. When a
ticket that bumps one merges meanwhile, the rebase brings in the new lockfile, and the check would run
against the old dependencies, so tutti runs the setup before the check whenever the rebase changes a
file `"files"` names (lockfiles and manifests by default). A conflict handed back to its worker after
such a rebase tells it to run the setup once the rebase has finished, before the check. The setup
runs always before the full check, which runs in a fresh worktree. A merge that changes
`checks.setup` in `.tutti/settings.json` has the run use the new one from then on (`SETUP: <id>'s
merge changed .tutti/settings.json on main: the setup is 'npm ci' from now on`).

The main checkout gets the same care: the merges fast-forward `main` there, so after a merge whose
commits change a file `"files"` names, tutti runs the setup in the main checkout too (`<id>: bun.lock
changed in its merge; running 'npm ci' in the main checkout <repo>, so that its dependencies match
main`), its whole output in `.tutti/run/setup.log` there. A failure unmerges nothing: it warns that
the main checkout's dependencies are behind (`SETUP: 'npm ci' fails in the main checkout <repo> after
<id>'s merge, so its dependencies are behind main; the whole output is in …. Run it there by hand`),
as do uncommitted changes to tracked files the setup leaves there, on which the next merge would
stop, `DIRTY_TREE`.

### A worker's own check

A worker doesn't run the whole merge check before it closes its ticket: tutti runs that on every
ticket before it merges it, and hands the ticket back when it fails. The worker prompt has a worker
check its own change instead: the suites on what it touches, the slower ones where they cover it,
and lint and type checks on the files it changed. A project with a script for that, such as
`scripts/check-own.sh`, names it in `"checks": { "own": { "command" } }`: the note on running a
check once (see [The worker prompt](workers.md#the-worker-prompt)) then gives it as the check to
run, in place of the merge check. tutti never runs it itself, and its files, as the other checks',
count as no ticket's in footprints. A merge that sets or changes it, or the merge check, in
`.tutti/settings.json` has the workers started or resumed from then on told the check as it is now.

### Sizing a check to its share

Other workers' checks run beside a worker's own, so tutti gives each worker its share of the
machine ([The checks' share](running.md#the-checks-share)): `TUTTI_CORES`, its cores, and
`TUTTI_MEMORY_MB`, the memory its checks may use, in MB, both as they stood as its session started, and
`TUTTI_SHARE_FILE`, the file the run keeps the share in as it changes, a JSON line
(`{"cores":3,"memory_mb":3584,"at":"…"}`). The merge check and the early check get the same
variables, the share as each starts. A check script that starts several processes, a test
runner's pool, Electron, a build's jobs, reads the file as it starts, or the variables where it
can't, and starts no more processes than the cores, nor than fit in the memory at what one process
takes:

```sh
# The share now, from the file tutti keeps it in, else as the session started.
cores=${TUTTI_CORES:-4}
memory_mb=${TUTTI_MEMORY_MB:-4096}
if [ -r "${TUTTI_SHARE_FILE:-}" ]; then
  cores=$(sed -n 's/.*"cores":\([0-9]*\).*/\1/p' "$TUTTI_SHARE_FILE")
  memory_mb=$(sed -n 's/.*"memory_mb":\([0-9]*\).*/\1/p' "$TUTTI_SHARE_FILE")
fi
# About 1.5 GB a test process: no more of them than fit, nor than the cores, and at least one.
jobs=$(( ${memory_mb:-4096} / 1536 ))
[ "$jobs" -le "${cores:-4}" ] || jobs=${cores:-4}
[ "$jobs" -ge 1 ] || jobs=1
npx vitest run --maxWorkers="$jobs"
```

tutti's own `scripts/test.ts` sizes its `bun test --parallel` processes by `TUTTI_CORES` so
(`coreShareOf`), and is to take the memory share as well.

## The requires list

What the project needs of the machine (a tool, a service running, a permission) is its requires list,
`"requires"` in `.tutti/settings.json`. Each entry has a `name` (letters, digits and
`. _ + -`), a `check` (a shell command, run in the main checkout, that exits 0 when it is met, such as
`command -v jq`), and either an `install` (a command that meets it, such as `brew install jq`) or a
`manual` step for a person (`start Docker Desktop`); `platforms`, `darwin` or `linux`, limits it to
those systems. An install runs without a terminal, so one that runs `sudo` (or `su`, `doas`,
`pkexec`) is refused as the settings load: give it as a manual step instead.

Each run checks the list as it starts, before its first ticket and before any worker it carries
over: every check, side by side, each within a minute; for one that fails, its install, one at a
time within the merge check's time limit, its whole output in `.tutti/run/requires-<name>.log`, then
the check again. It says what it did under the `START` block (`REQUIRES: jq met`), and for what is
still missing it stops at once with one line, exit 2, rather than leave every ticket to fail on it:

```
REQUIREMENTS_MISSING: docker (start Docker Desktop); meet it (each entry of 'requires' in .tutti/settings.json says how), then run again
```

A ticket that changes the list (the environment ticket a spec's breakdown files first, say) has
the run take the new list once it merges and check it again before the next ticket starts, in the
same way: what is still missing stops the run, the tickets running then finishing first, and the
workers started from then on are told the list as it is now.

`tutti init` checks the list too, installing what it can, a line of its summary for each entry.
`tutti requires` checks it at any time and prints each entry's state (`jq: met`, `docker: missing:
start Docker Desktop`), exit 2 for one missing; `--no-install` only checks.

Workers are told of the list, with the entries it has: a ticket that needs something the list lacks
adds an entry for it and installs it with that entry's own install, never by hand outside the list,
so the next machine has it too; a manual step is asked of you as a question. Each worker has
tutti's `requires_check` tool, which checks and installs the list in its worktree, and
`requires_readme`, which writes that README's section on what to install. `requires_check` runs only
the entries your main checkout's list has, there; an entry the worker's branch adds or changes it
gives back to the worker to run with Bash, where your permission mode sees the commands.

**The README's section.** People read the README to set a machine up; written apart from the list, it
drifts. So the README's section on what to install is generated from the list, between
`<!-- tutti:requires -->` and `<!-- /tutti:requires -->`: `tutti requires --markdown` prints it,
`tutti requires --readme` writes it into `README.md`, replacing the section or adding one at its end.
`tutti init` writes it into a README that has none (where the list has entries) and keeps it up to
date; a run's start warns `README_STALE` under its `START` line when it differs from the list; and a
worker that changes the list is told to write it again in the same commit.

## The verifier

The verifier is a subagent, `.claude/agents/verifier.md`, that checks a ticket's change against the
ticket in a fresh context: it reads the ticket and the commits naming it, quotes the worker's own
passing check when the worker's commit is HEAD and nothing is uncommitted (else it runs the suites on
what the change touches, leaving the whole suite to the merge check), checks each acceptance
criterion, and answers `PASS` or `FAIL` with each gap it found, then the report of its checks.
Its checks trace the change's tests to the ticket's criteria: (a) the ticket's class is noted, a
line of its notes that starts `Tests:`, and the diff fits it; (b) each criterion and failure case has
a test that names it; (c) no commit but the test writer's `Criteria tests (<ID>)` ones changed the
files those commits added (without such a commit, as where the project doesn't use the test writer,
(c) has nothing to check); (d) each changed expectation of an existing test names a criterion that
asks for it; and (e) it breaks the change: for each criterion it breaks the code that implements it
in place, in the worker's worktree, one break at a time, runs that criterion's tests alone, which
must fail, and restores the file with git after each. A test that still passes with its code broken
is a gap; a criterion no code of the change implements is said to have no break. It ends by quoting
`git status --porcelain`, empty, and `git rev-parse HEAD`, the commit the worker gave it. It
changes nothing else: no commit, no `bd` update, no edit that outlives its break.

`init` writes it when you choose it (or `--verifier`), filled in with the project's stack and checks,
and adds a `## Verify` section to the worker prompt: before closing its ticket, a worker runs it,
checks that its worktree is clean and at the commit it gave once the verifier has answered,
restoring it with git where it isn't, fixes the gaps it reports, and asks again with the earlier
rounds' findings, three rounds at most; where a round disagrees with an earlier one
(`DISAGREES WITH ROUND <n>:`), the worker asks you which holds rather than go round again. Each ticket then costs a
subagent's run too. tutti runs the verifier in the foreground, whatever the worker asks for, so the
worker's turn waits for its answer.

## The test writer

The test writer is a subagent, `.claude/agents/test-writer.md`, that writes a ticket's tests from its
acceptance criteria in a fresh context, before the worker writes the code: given only the ticket's
ID, it writes at least one test for each criterion and failure case, its expected values from the
ticket, sees each fail for the missing behaviour, and commits them as `Criteria tests (<ticket>)`.
A misreading of the worker's then isn't in both the tests and the code.

`init` writes it when you choose it (or `--test-writer`), filled in with the project's stack and
checks, as it does the verifier, and adds a `## Tests` section to the worker prompt, before
`## Verify` where that is there: once a behaviour ticket's criteria are settled, the worker commits
the seam (the names the tests need, with no behaviour), calls the test writer, implements until its
tests pass, and never edits, skips or weakens one; a test it believes wrong goes back to the test
writer. A file already there is kept as it is, and the question isn't asked again where it is there
and the worker prompt calls it. Each ticket then costs a subagent's run too. tutti runs the test
writer in the foreground, whatever the worker asks for.

## Keeping the worker prompt and the verifier up to date

`init` writes `.tutti/worker-prompt.md`, `.claude/agents/verifier.md`,
`.claude/agents/test-writer.md` and `.claude/skills/create-check-suite/SKILL.md` from tutti's
templates, and from then on they are the
project's: `init` keeps them as they are. So that a project still hears of
what tutti changes in its templates later, `.tutti/settings.json` records the version of each
template its files came from (`"templates"`), as `init` writes them; a project set up before, or a
prompt imported from orchestra, has its files read for each change's words instead.

A run says under its `START` line when one of them is older than tutti's template, naming the
sections changed since and what changed in them:

```
  templates: .tutti/worker-prompt.md is older than tutti's worker prompt template, which has since changed the opening (a worker checks its own change and leaves the whole suite to the merge check) and Close (a ticket closes once the worker's own checks pass): tutti init --update rewrites those sections from the template, keeping the rest of the file, and shows the diff to commit
```

`init` says it too of the files it keeps. `tutti init --update` takes the changes: it rewrites only
those sections from the templates, keeping the rest of each file, your own sections included (the
worker prompt's lines on how to run each suite on part of the project among them), records the
templates' versions in `.tutti/settings.json`, adds neither the test writer nor its `## Tests`
section to a project that didn't choose it, adds `"keep_awake": true` there where it has no
`keep_awake`, prints the diff, and leaves the commit to you. A
section it rewrote loses your edits in it: read the diff, and carry over what you want to keep.

## The settings

`.tutti/settings.json` holds the project's settings, committed and shared. Every key has a default,
so a key or a section can be left out; an unknown key, or a value of the wrong kind, stops a run, all
problems listed at once. Times are strings: `"30m"`, `"2h"`, `"1h30m"`, `"90s"`. Here is every key,
for a project that sets them all; the table below gives each one's default:

```json
{
  "$schema": "https://raw.githubusercontent.com/noesis-sol/tutti/main/schema/settings.json",
  "version": 1,
  "concurrent": 1,
  "pressure_cap": true,
  "keep_awake": true,
  "exclude_worktrees": true,
  "checks": {
    "fast": { "command": "scripts/check-fast.sh", "timeout": "30m" },
    "full": { "command": "scripts/check-full.sh", "timeout": "60m" },
    "own": { "command": null },
    "setup": { "command": "bun install --frozen-lockfile", "files": ["bun.lock", "package.json"] }
  },
  "requires": [
    { "name": "jq", "check": "command -v jq", "install": "brew install jq", "platforms": ["darwin"] },
    { "name": "docker", "check": "docker info", "manual": "start Docker Desktop" }
  ],
  "workers": {
    "mcp_servers": ["postgres"],
    "permission_mode": "auto",
    "effort": "high",
    "model": null,
    "ticket_limit": "2h",
    "ask_user_question": true,
    "sandbox": {
      "allow_write": [],
      "allowed_domains": ["registry.npmjs.org"],
      "excluded_commands": []
    },
    "label_paths": {}
  },
  "templates": { "worker_prompt": 6, "verifier": 2, "test_writer": 1, "check_suite_skill": 1 },
  "organs": {
    "effort": null,
    "model": null,
    "triage": true,
    "review": true,
    "critic": true,
    "critic_every": 5,
    "critic_tickets": 5,
    "auditor": false
  },
  "playbook": {
    "enabled": true,
    "reflect_every": 5,
    "lessons_proposed": 3,
    "lessons_injected": 5,
    "judged_after": 10,
    "pool_cap": 30
  },
  "spec": { "timeout": "60m", "effort": "high" },
  "queue": { "exclude_types": ["epic"], "footprint": true, "shared_files": ["test/FEATURES.md"] },
  "vendored": [],
  "merge": {
    "resolve_conflicts": true,
    "resolve_timeout": "20m",
    "conflict_wait": "15m",
    "check_hand_backs": 2,
    "train": 1,
    "early_check": true
  },
  "environment_hold": { "count": 2, "window": "2m", "probe": "10m" },
  "ui": { "colour_scheme": "tutti" }
}
```

| Key | Default | |
|---|---|---|
| `$schema` | | the published [JSON Schema](../schema/settings.json), so editors complete and check the file |
| `version` | `1` | the format |
| `concurrent` | `1` | tickets at the same time, 1 to 16; `-c` for a run |
| `keep_awake` | `true` | runs keep the machine from sleeping when idle, the repository's default; `false` turns it off, and yours in the user config wins over it; [Keeping the machine awake](running.md#keeping-the-machine-awake) |
| `exclude_worktrees` | `true` | on macOS, runs exclude the worktrees' folder from Time Machine; `false` leaves it as it is; [Where the worktrees go](running.md#where-the-worktrees-go) |
| `pressure_cap` | `true` | the run allows fewer workers under memory pressure and more again as it passes; `false` keeps them at `concurrent`; [Memory pressure](running.md#memory-pressure) |
| `checks.fast.command` | none | the merge check; [The checks](#the-checks) |
| `checks.fast.timeout` | `"30m"` | its time limit; `--check-timeout` for a run |
| `checks.full.command` | none | the full check |
| `checks.full.timeout` | `"60m"` | its time limit; `--check-full-timeout` for a run |
| `checks.own.command` | none | a worker's check of its own change; [A worker's own check](#a-workers-own-check) |
| `checks.setup.command` | none | installs the dependencies in a worktree |
| `checks.setup.files` | lockfiles and manifests | the files (globs) whose change has the setup run |
| `requires` | `[]` | what the project's machine must have, checked as each run starts; [The requires list](#the-requires-list) |
| `workers.mcp_servers` | `[]` | the MCP servers workers get, by name: none by default; [MCP servers](workers.md#mcp-servers) |
| `workers.permission_mode` | `"auto"` | `auto`, `default` or `acceptEdits`; [Permissions](workers.md#permissions) |
| `workers.effort` | `"high"` | `low`, `medium`, `high`, `xhigh` or `max`, or `null` for Claude Code's; `--worker-effort` for a run; the feature interview's too |
| `workers.model` | Claude Code's | `opus` as `init` writes it; `null` for Claude Code's; `--worker-model` for a run |
| `workers.ticket_limit` | none | how long a worker may go on after dispatch before the run holds; `--ticket-limit` for a run |
| `workers.ask_user_question` | `true` | whether workers may ask you quick questions; [Attention requests](workers.md#attention-requests) |
| `workers.sandbox` | none | runs workers' commands in Claude Code's sandbox: `{}`, or with `allow_write`, `allowed_domains` and `excluded_commands`; [The sandbox](workers.md#the-sandbox) |
| `workers.label_paths` | `{}` | the files a ticket's worker may edit, by the ticket's label: `{ "docs": ["docs/"] }`; [Limits by label](workers.md#limits-by-label) |
| `templates.worker_prompt`, `templates.verifier`, `templates.test_writer`, `templates.check_suite_skill` | `0` | the versions of tutti's templates the worker prompt, the verifier, the test writer and the create-check-suite skill came from, which `init` records; [Keeping them up to date](#keeping-the-worker-prompt-and-the-verifier-up-to-date) |
| `organs.effort`, `organs.model` | each organ's | every organ's effort and model; [Organs](organs.md) |
| `organs.triage` | `true` | the triage organ; `--triage` for a run |
| `organs.review` | `true` | the run report; `--review` for a run |
| `organs.critic` | `true` | the critic, which reviews merged work mid-run and files follow-up tickets; [The critic](organs.md#the-critic) |
| `organs.critic_every` | `5` | the critic reviews one of every this many merges; `0` only those whose scorecard is in the run's worst decile |
| `organs.critic_tickets` | `5` | the most tickets the critic files in a run |
| `organs.auditor` | `false` | the auditor, which reads each ended ticket's transcript against a rubric for its scorecard, a model turn a ticket; [The auditor](organs.md#the-auditor) |
| `playbook.enabled` | `true` | the playbook of lessons from the project's tickets: reflecting, the lessons in workers' prompts and their counts; [The playbook](organs.md#the-reflector-and-the-playbook) |
| `playbook.reflect_every` | `5` | the reflector reads every this many ended tickets; `0` only after a cluster of failures |
| `playbook.lessons_proposed` | `3` | the most lessons one reflection proposes |
| `playbook.lessons_injected` | `5` | the most lessons a worker's prompt gets |
| `playbook.judged_after` | `10` | a lesson is judged against its holdout after this many uses; `0` only a measured harm retires one |
| `playbook.pool_cap` | `30` | the most lessons the pool holds; a new one past it displaces another |
| `spec.timeout`, `spec.effort` | `"60m"`, `"high"` | how long a spec's breakdown may take, and its effort; `--spec-timeout`, `--spec-effort` for a run; [A whole app from a spec](running.md#a-whole-app-from-a-spec) |
| `queue.exclude_types` | `["epic"]` | issue types a run never takes; epics never run whatever it says |
| `queue.footprint` | `true` | keep tickets that share a function or an area label apart, and warn of two sharing a file; [Footprints](running.md#footprints) |
| `queue.shared_files` | `[]` | files two tickets share without a warning, a `tutti plan` link or a conflict wait, paths or globs (a name without a slash matches in any folder), as the features map `init` lists as it files the test work; [Footprints](running.md#footprints) |
| `vendored` | `[]` | paths that are no part of the project's own files, as globs (a name without a slash matches in any folder): a subtree of another project's, which no footprint names; `linguist-vendored` in `.gitattributes` counts as well, and `init` writes neither; [Footprints](running.md#footprints) |
| `merge.resolve_conflicts` | `true` | hand a rebase's conflicts back to the ticket's worker; `--resolve-conflicts` for a run |
| `merge.resolve_timeout` | `"20m"` | how long the worker has for a hand-back |
| `merge.conflict_wait` | `"15m"` | how long a ticket waiting to merge waits for one still resolving a conflict in a file its branch changes; `"0"` for none; [The merge queue](running.md#the-merge-queue) |
| `merge.check_hand_backs` | `2` | how often a check failing on the rebased branch is handed back; `0` for never |
| `merge.train` | `1` | how many tickets waiting to merge are checked ahead of their turn; `0` for none; [The merge queue](running.md#the-merge-queue) |
| `merge.early_check` | `true` | check a ticket's branch early, rebased onto the base while its worker's verifier runs, so that its turn merges it with no second check; `false` for none; [The merge queue](running.md#the-merge-queue) |
| `environment_hold.count` | `2` | tickets in a row failing at once that hold the run; `0` turns the hold off |
| `environment_hold.window` | `"2m"` | how soon after dispatch a failure counts as at once |
| `environment_hold.probe` | `"10m"` | how long after the hold the machine is probed; `"0"` for no probe |
| `ui.colour_scheme` | `"tutti"` | the project's colour scheme; yours wins over it; [Colour schemes](colour-schemes.md) |

A run's flags override the settings for that run; [Running](running.md#options) lists them.

### The linear block

The Linear sync is off unless the settings hold a `linear` block, which the example above leaves
out, as `init` does unless you set the sync up. Its presence is what turns the sync on; there is no
on or off key, and the user config can't turn it on. Without the block a run knows nothing of
Linear: no `bd linear`, no check and no line of output. [The Linear sync](linear.md) takes you
from no key to a synced run and back to off: the key, the Todo gate, what goes to Linear and what
never does, and what a failed pull or push means.

```json
{
  "linear": { "team": "NOE", "pull_every": "10m" }
}
```

| Key | Default | |
|---|---|---|
| `linear.team` | required | the Linear team's key, as its issues' identifiers start with it: `NOE` in `NOE-12` |
| `linear.pull_every` | `"10m"` | how often a run pulls from Linear after the pull as it starts; `"0"` for that one only |

The credentials come only from the environment: `LINEAR_API_KEY`, or `LINEAR_OAUTH_CLIENT_ID` and
`LINEAR_OAUTH_CLIENT_SECRET` for automation. With the block there, a run's start checks for them,
for a `bd` that has `bd linear`, and for bd's state map (`linear.state_map.<type>` for each of
Linear's `backlog`, `unstarted`, `started`, `completed` and `canceled`), and warns of each one
missing in its START block, `linear: not syncing: …`, starting without the sync rather than not
at all. Otherwise the START block names it: `linear: NOE, pull at start and every 10m`.
`--no-linear` (or `TUTTI_NO_LINEAR=1`) runs once without it, the START block saying
`linear: off, --no-linear`. Removing the block turns the sync off; tickets already linked keep
their Linear link.

#### Turning it on: `tutti linear setup`

`tutti linear setup` writes the block, and the configuration bd's Linear sync needs, in a project
`tutti init` has set up; `tutti init`'s *Sync tickets with Linear?* takes the same steps
([Workers](#workers)). It needs a personal API key in the environment:

1. Create one in Linear, under Settings, Account, Security & access
   (<https://linear.app/settings/account/security>).
2. Export it in your shell's profile (`~/.zshrc`, `~/.bashrc`), so that every shell that starts
   tutti has it: `export LINEAR_API_KEY=lin_api_...`, then open a new shell.

tutti never stores the key: it isn't written to the settings, to bd's configuration (which the
Beads database syncs to its git remote) or to the log, and only the `bd linear` processes tutti
starts get it, never a worker, a check or an organ. Without it, `tutti linear setup` says where to
create one and how to export it, and writes nothing.

With the key, it reads the teams the key reaches from Linear's API and asks which one to sync with
(`--team NOE` answers it; a key that reaches one team takes it), reads that team's workflow states,
and shows the mapping:

```
Linear team NOE (Noesis)
Linear to Beads: backlog deferred, unstarted open, started in_progress, completed closed, canceled closed; an issue in Backlog waits, deferred, until it is moved to Todo
Beads to Linear: open Todo, in_progress In Progress, deferred Backlog, closed Done
```

An issue filed in Linear's Backlog is pulled as a deferred ticket, which no run starts; moving it
to Todo hands it to tutti. Where the team has more than one state of a type, such as In Progress
and In Review, both started, setup asks which one a ticket in progress moves the Linear issue to,
the first by Linear's order offered first. It then sets bd's `linear.team_id`,
`linear.state_map.<type>` and `linear.outbound_state_map.<status>` with `bd config set`, writes the
block, and lists what it changed. Run again, it sets only what differs, and says `Nothing changed`
when nothing does. Without a terminal it asks nothing: each state is the first of its type, and a
key that reaches several teams needs `--team`.

`keep_awake` is in both places on purpose: the project's settings say whether its runs keep the
machine awake by default, and your user config overrides that for you, as keeping a machine awake
is the choice of whoever runs tutti on it. `init` writes `"keep_awake": true`, and `init --update`
adds it where it is missing.

## The user config

`$XDG_CONFIG_HOME/tutti/config.json` (`~/.config/tutti/config.json` by default) holds your own
preferences, for every project. A missing file gives the defaults; an unknown key, or a value of the
wrong kind, stops a run.

```json
{
  "$schema": "https://raw.githubusercontent.com/noesis-sol/tutti/main/schema/user-config.json",
  "mouse": true,
  "notify": true,
  "billing": "subscription",
  "appearance": "auto",
  "colour_scheme": null,
  "keep_awake": null
}
```

| Key | Default | |
|---|---|---|
| `$schema` | | the published [JSON Schema](../schema/user-config.json), so editors complete and check the file |
| `mouse` | `true` | `false` leaves the mouse to the terminal; `--no-mouse` for a run or `tutti init` |
| `notify` | `true` | desktop notifications; `--notify` for a run |
| `billing` | `"subscription"` | `"api"` keeps `ANTHROPIC_API_KEY` beside a subscription login; `--billing` for a run |
| `appearance` | `"auto"` | `"light"` or `"dark"` fixes the colour scheme's variant; `TUTTI_APPEARANCE` |
| `colour_scheme` | none | your colour scheme, over the project's; `--colour-scheme` for a run |
| `keep_awake` | none | `false` keeps your runs from keeping the machine awake, `true` has them keep it awake, over the project's `keep_awake`; none: the project's; [Keeping the machine awake](running.md#keeping-the-machine-awake) |

Your own colour schemes go in `colour-schemes/` beside it (see [Colour schemes](colour-schemes.md)).
