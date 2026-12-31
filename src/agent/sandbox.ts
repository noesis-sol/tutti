// Claude Code's sandbox for the workers' commands (§ 4.1), on where the settings have
// workers.sandbox: the operating system holds what Bash and Monitor run, and all they start, to
// some paths and hosts, where a permission rule only reads a command's text. Claude's file tools,
// hooks and MCP servers run outside it.
//
// Turned on bare it breaks a worker: bd can't write its database, in the main checkout, nor macOS's
// mktemp its folder. git's writes to the main checkout's .git Claude Code allows itself, but for
// its hooks and config. .beads/hooks, where bd has git find its hooks, is kept from it here: git
// would run what a command left there outside the sandbox.
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import type { SandboxSettings } from "@anthropic-ai/claude-agent-sdk"
import type { AppConfigValue } from "../core/AppConfig.ts"

/**
 * The credentials no sandboxed command reads: Claude Code hides them itself only from 2.1.341.
 * Those everyday commands use (npm's, gh's, Docker's) are left to the project's Read deny rules,
 * which the sandbox follows.
 */
export const hiddenCredentials: ReadonlyArray<string> = [
  "~/.ssh",
  "~/.aws",
  "~/.config/gcloud",
  "~/.azure",
  "~/.gnupg",
]

/** An allow_write path as the sandbox takes it: one neither absolute nor from ~/ is `repo`'s. */
const writable = (path: string, repo: string): string =>
  isAbsolute(path) || path === "~" || path.startsWith("~/") ? path : join(repo, path)

/**
 * The SDK's sandbox option for the workers' sessions, or undefined where the settings have none.
 * No command is run again outside it when it fails there: only excluded_commands run outside.
 * Where the sandbox can't start (bubblewrap missing on Linux) the SDK fails the session, the login
 * probe's first.
 */
export const workersSandbox = (
  config: Pick<AppConfigValue, "repo" | "settings">,
): SandboxSettings | undefined => {
  const { sandbox } = config.settings.workers
  if (sandbox === null) return undefined
  const beads = join(config.repo, ".beads")
  return {
    enabled: true,
    failIfUnavailable: true,
    // The permission mode decides each command as it does without the sandbox.
    autoAllowBashIfSandboxed: false,
    allowUnsandboxedCommands: false,
    filesystem: {
      allowWrite: [
        beads,
        // bd's lock, beside its folder: without it bd says so and goes on unlocked.
        `${beads}.gate.lock`,
        tmpdir(),
        ...sandbox.allow_write.map((path) => writable(path, config.repo)),
      ],
      denyWrite: [join(beads, "hooks")],
      denyRead: [...hiddenCredentials],
    },
    network: { allowedDomains: [...sandbox.allowed_domains], allowLocalBinding: true },
    excludedCommands: [...sandbox.excluded_commands],
  }
}
