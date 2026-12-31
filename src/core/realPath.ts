// Where a path a tool names really is, symlinks resolved, and whether that is in a folder: for the
// hooks that hold a session's file tools to some paths (the scout's confinement, a worker's edit
// limit).
import { readlinkSync, realpathSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"

// The most dangling symlinks followed one after another, as the system's own limit is about: a
// ring of them ends there.
const linkLimit = 40

/**
 * `path` as a tool names it, made absolute from `cwd` with a leading `~` as `home`, and then real:
 * its longest part that exists through realpath, the rest after it. A symlink to what isn't there
 * yet is followed too, as writing through it makes the file it leads to.
 */
export const realPath = (path: string, cwd: string, home: string): string => {
  const expanded = path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path
  let head = resolve(cwd, expanded)
  let links = 0
  const rest: Array<string> = []
  for (;;) {
    try {
      return join(realpathSync(head), ...rest)
    } catch {
      const to = links < linkLimit ? linkTarget(head) : undefined
      if (to !== undefined) {
        links++
        head = to
        continue
      }
      const up = dirname(head)
      if (up === head) return join(head, ...rest)
      rest.unshift(head.slice(up.length).replace(/^[/\\]+/, ""))
      head = up
    }
  }
}

/** Where the symlink `path` leads, from the real folder it is in; undefined for no symlink. */
const linkTarget = (path: string): string | undefined => {
  try {
    return resolve(realpathSync(dirname(path)), readlinkSync(path))
  } catch {
    return undefined
  }
}

/** Whether `path`, real, lies in `root`, real. */
export const inside = (root: string, path: string): boolean =>
  path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
