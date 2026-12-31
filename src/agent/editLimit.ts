// A worker's edit limit (§ 4.1): the settings' workers.label_paths say which files a ticket with a
// label may change, and a PreToolUse hook denies a call of Claude's file-editing tools that changes
// another. The hook runs for the worker's subagents too, and comes before the permission mode, so
// it holds whatever the settings allow. It doesn't see what a Bash command writes.
import { homedir } from "node:os"
import { relative, sep } from "node:path"
import type { HookCallbackMatcher, HookInput, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk"
import { Predicate } from "effect"
import { inside, realPath } from "../core/realPath.ts"
import { nfc, settingsGlobMatch } from "../text/glob.ts"

/** What a ticket's worker may edit: the labels that limit it, and the globs they allow. */
export interface EditLimit {
  readonly labels: ReadonlyArray<string>
  readonly globs: ReadonlyArray<string>
}

/** The tools the limit holds, each with the argument that names the file it changes. */
const pathArgument: ReadonlyMap<string, string> = new Map([
  ["Edit", "file_path"],
  ["Write", "file_path"],
  ["MultiEdit", "file_path"],
  ["NotebookEdit", "notebook_path"],
])

/**
 * The limit a ticket's `labels` put on its worker, by the settings' `labelPaths`: every glob of each
 * label there; undefined when none is.
 */
export const editLimitOf = (
  labels: ReadonlyArray<string>,
  labelPaths: Readonly<Record<string, ReadonlyArray<string>>>,
): EditLimit | undefined => {
  const limiting = labels.filter((label) => Object.hasOwn(labelPaths, label))
  if (limiting.length === 0) return undefined
  return {
    labels: limiting,
    globs: [...new Set(limiting.flatMap((label) => labelPaths[label] ?? []))],
  }
}

/** Whether `glob`, as the settings write it, one ending in a slash a folder, allows `file`. */
const allows = (glob: string, file: string): boolean =>
  settingsGlobMatch(nfc(glob.endsWith("/") ? `${glob}**` : glob), nfc(file))

/** The folders a worker's files are judged in: its worktree and the main checkout. */
export interface LimitedFolders {
  readonly worktree: string
  readonly repo: string
}

/** Why the call of `tool` with `input` is denied under `limit`; undefined to let it be. */
export const beyondLimit = (
  limit: EditLimit,
  folders: LimitedFolders,
  tool: string,
  input: unknown,
): string | undefined => {
  const argument = pathArgument.get(tool)
  if (argument === undefined) return undefined
  const named = Predicate.isObject(input) ? input[argument] : undefined
  const by = `the ticket's ${limit.labels.length === 1 ? "label" : "labels"} ${limit.labels.join(", ")}`
  if (typeof named !== "string") return `${tool}'s ${argument} isn't a path, and ${by} limits edits`
  const home = homedir()
  const path = realPath(named, folders.worktree, home)
  // The worktree first: it may be in the main checkout.
  const root = [folders.worktree, folders.repo]
    .map((folder) => realPath(folder, "/", home))
    .find((folder) => inside(folder, path))
  if (root === undefined) return undefined
  const file = relative(root, path).split(sep).join("/")
  if (limit.globs.some((glob) => allows(glob, file))) return undefined
  const may = limit.globs.length === 0 ? "no file" : `only ${limit.globs.join(", ")}`
  return (
    `${file} is outside what ${by} lets this worker edit: ${may} (workers.label_paths in ` +
    `.tutti/settings.json). Don't change it another way, such as with Bash: if the ticket needs it, ` +
    `say so in its notes`
  )
}

/** What the hook returns for `input`: a denial with its reason, or no decision. */
const decide = (limit: EditLimit, folders: LimitedFolders, input: HookInput): HookJSONOutput => {
  let reason: string | undefined
  try {
    if (input.hook_event_name !== "PreToolUse") return {}
    reason = beyondLimit(limit, folders, input.tool_name, input.tool_input)
  } catch (error) {
    // A call the hook can't decide on is denied.
    reason = `the ticket's edit limit failed: ${error instanceof Error ? error.message : error}`
  }
  if (reason === undefined) return {}
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `${reason}.`,
    },
  }
}

/** The PreToolUse hook that holds a worker's file tools to `limit`, in `folders`. */
export const limitEdits = (limit: EditLimit, folders: LimitedFolders): HookCallbackMatcher => ({
  matcher: [...pathArgument.keys()].join("|"),
  hooks: [async (input) => decide(limit, folders, input)],
})
