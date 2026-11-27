// scripts/check-own-units.ts: what a module's top-level statements declare and name, for
// scripts/check-own.ts to pick the tests a change reaches by its declarations, not its modules.
//
// A module is read as Bun runs it: Bun's transpiler takes out its types, its type-only imports and
// its comments and turns its JSX into calls, and the JavaScript it prints is split into top-level
// statements (units). A unit declares names (const, let, var, function, class, an import's
// bindings, an export list's, export default's "default") or runs as the module loads (an
// expression, a side-effect import, a describe or test call). It names every identifier its text
// holds, property names and shadowed locals too: a unit may use more than it does, never less. Its
// text, which a change is told by, holds every token's, a string's and a template literal's
// characters too: a message reworded changes the declaration that says it.
//
// A change to a module, its text before and after compared unit by unit, is the names whose units'
// text differs and whether what runs as it loads does (unitChanges). From there (reach) a changed
// name reaches the units of its module that name it, the bindings of the modules that import it
// (a namespace import, a re-export and export * too) and the units that import its module
// dynamically; a change to what runs as a module loads reaches every module that loads it, as the
// import graph did before. A test file is reached when what runs as it loads is: its describe and
// test calls name what they use. A module run by its path (bun src/main.ts) reaches what runs it
// whole on any change that reaches it. A module whose text can't be read so, or whose text before
// isn't known, counts as changed whole: every name it declares, and what runs as it loads.

/** A top-level statement of a module, as Bun prints it. */
export interface Unit {
  /** The names it declares; undefined for a statement that runs as the module loads. */
  readonly names: ReadonlyArray<string> | undefined
  /** Every identifier in its text. */
  readonly words: ReadonlySet<string>
  /** The specifiers it imports dynamically, import("x") or require("x"). */
  readonly loads: ReadonlyArray<string>
  /** Its text as Bun prints it, to compare with the text before. */
  readonly text: string
}

/** What a local name or an exported one is bound to in another module: "*" for all of it. */
export interface Binding {
  readonly specifier: string
  readonly name: string
}

/** A module's units, its bindings to other modules, and the modules it re-exports whole. */
export interface Units {
  readonly units: ReadonlyArray<Unit>
  /** Each imported or re-exported name, by the name it has in this module. */
  readonly bindings: ReadonlyMap<string, Binding>
  /** The specifiers of its export * from statements. */
  readonly starExports: ReadonlyArray<string>
}

interface Token {
  readonly kind: "word" | "string" | "template" | "regex" | "number" | "punct"
  readonly text: string
  /** Whether a line break comes between it and the token before. */
  readonly newline: boolean
}

/** The words after which a / starts a regular expression rather than divides. */
const beforeExpression = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
])

const wordStart = /[\p{ID_Start}_$#]/u
const wordPart = /[\p{ID_Continue}$]/u

/**
 * The tokens of JavaScript as Bun prints it, a template literal's ${} expressions among them, or
 * undefined where the text isn't read to its end (a string or a comment left open).
 */
export const tokens = (js: string): ReadonlyArray<Token> | undefined => {
  const out: Array<Token> = []
  // Each open brace: true for a template literal's ${, whose } goes back into the template.
  const braces: Array<boolean> = []
  let at = 0
  let newline = false
  const push = (kind: Token["kind"], text: string) => {
    out.push({ kind, text, newline })
    newline = false
  }
  // A template literal's text from `start`, to its end or its next ${, its characters the token's
  // text, which a change of a message's wording changes; false where it runs out.
  const template = (start: number): boolean => {
    while (at < js.length) {
      const char = js[at]
      if (char === "\\") at += 2
      else if (char === "`") {
        at++
        push("template", js.slice(start, at))
        return true
      } else if (char === "$" && js[at + 1] === "{") {
        push("template", js.slice(start, at))
        at += 2
        braces.push(true)
        push("punct", "${")
        return true
      } else at++
    }
    return false
  }
  while (at < js.length) {
    const char = js[at] ?? ""
    if (char === "\n") {
      newline = true
      at++
    } else if (/\s/.test(char)) at++
    else if (char === "/" && js[at + 1] === "/") {
      const end = js.indexOf("\n", at)
      at = end === -1 ? js.length : end
    } else if (char === "/" && js[at + 1] === "*") {
      const end = js.indexOf("*/", at + 2)
      if (end === -1) return undefined
      if (js.slice(at, end).includes("\n")) newline = true
      at = end + 2
    } else if (char === '"' || char === "'") {
      const start = at++
      while (at < js.length && js[at] !== char) {
        if (js[at] === "\n") return undefined
        at += js[at] === "\\" ? 2 : 1
      }
      if (at >= js.length) return undefined
      at++
      push("string", js.slice(start, at))
    } else if (char === "`") {
      at++
      if (!template(at - 1)) return undefined
    } else if (wordStart.test(char)) {
      const start = at++
      while (at < js.length && wordPart.test(js[at] ?? "")) at++
      push("word", js.slice(start, at))
    } else if (/[0-9]/.test(char) || (char === "." && /[0-9]/.test(js[at + 1] ?? ""))) {
      const start = at++
      while (at < js.length && /[\w.]/.test(js[at] ?? "")) at++
      push("number", js.slice(start, at))
    } else if (char === "/" && regexMayStart(out.at(-1), out.at(-2))) {
      const end = regexEnd(js, at)
      if (end === undefined) {
        at++
        push("punct", "/")
      } else {
        push("regex", js.slice(at, end))
        at = end
      }
    } else if (char === "}" && braces.at(-1) === true) {
      braces.pop()
      at++
      push("punct", "}")
      if (!template(at)) return undefined
    } else {
      if (char === "{") braces.push(false)
      else if (char === "}") braces.pop()
      at++
      push("punct", char)
    }
  }
  return out
}

/** Whether a / after `last`, and `before` it, starts a regular expression: x++ / y divides. */
const regexMayStart = (last: Token | undefined, before: Token | undefined): boolean =>
  last === undefined ||
  (last.kind === "punct" &&
    !")]}".includes(last.text) &&
    !("+-".includes(last.text) && before?.text === last.text)) ||
  (last.kind === "word" && beforeExpression.has(last.text))

/** Where a regular expression that starts at `start` ends, its flags included; undefined if not one. */
const regexEnd = (js: string, start: number): number | undefined => {
  let at = start + 1
  let inClass = false
  while (at < js.length) {
    const char = js[at]
    if (char === "\n") return undefined
    if (char === "\\") at += 2
    else {
      if (char === "[") inClass = true
      else if (char === "]") inClass = false
      else if (char === "/" && !inClass) {
        at++
        while (at < js.length && /[a-z]/.test(js[at] ?? "")) at++
        return at
      }
      at++
    }
  }
  return undefined
}

/** The words that may follow a block's } in the same statement. */
const sameStatement = new Set(["else", "catch", "finally", "while", "instanceof", "in", "of", "as"])

/** The punctuation that, on the line after a block's }, goes on with its statement. */
const goesOn = ".?:,=+-*/%&|^<>)]}"

/**
 * Whether a block's } ends its statement, `next` the token after it: Bun ends every statement but a
 * declaration of a function or a class, or a block, with a ;, and starts the next on a line of its
 * own, an IIFE's ( or an array's [ too.
 */
const endsAfterBlock = (next: Token | undefined): boolean =>
  next === undefined ||
  (next.newline &&
    !(next.kind === "word" && sameStatement.has(next.text)) &&
    !(next.kind === "punct" && goesOn.includes(next.text)))

/** The top-level statements of a module's tokens: each ends at a ; or a block's } that ends it. */
const statements = (all: ReadonlyArray<Token>): ReadonlyArray<ReadonlyArray<Token>> => {
  const out: Array<Array<Token>> = []
  let current: Array<Token> = []
  let depth = 0
  all.forEach((token, at) => {
    current.push(token)
    if (token.kind === "punct") {
      if ("([{".includes(token.text) || token.text === "${") depth++
      else if (")]}".includes(token.text)) depth--
    }
    if (depth !== 0) return
    const next = all[at + 1]
    const ends =
      token.kind === "punct" && (token.text === ";" || (token.text === "}" && endsAfterBlock(next)))
    if (ends) {
      out.push(current)
      current = []
    }
  })
  if (current.length > 0) out.push(current)
  return out
}

const unquote = (token: Token | undefined): string | undefined =>
  token?.kind === "string" ? token.text.slice(1, -1) : undefined

/** The specifier after `from` in a statement's tokens, or undefined. */
const fromSpecifier = (statement: ReadonlyArray<Token>): string | undefined => {
  const at = statement.findIndex((token) => token.kind === "word" && token.text === "from")
  return at === -1 ? undefined : unquote(statement[at + 1])
}

/**
 * The pairs of a { a, b as c } list starting at `start`: [the name in the braces, the name after
 * as, or the same].
 */
const namedList = (statement: ReadonlyArray<Token>, start: number): Array<[string, string]> => {
  const pairs: Array<[string, string]> = []
  let at = start + 1
  while (at < statement.length && statement[at]?.text !== "}") {
    const first = statement[at]
    if (first?.kind === "word" || first?.kind === "string") {
      const name = unquote(first) ?? first.text
      if (statement[at + 1]?.text === "as") {
        const alias = statement[at + 2]
        pairs.push([name, unquote(alias) ?? alias?.text ?? name])
        at += 3
        continue
      }
      pairs.push([name, name])
    }
    at++
  }
  return pairs
}

/** The names a const, let or var statement declares: the words of its patterns, before each =. */
const declared = (statement: ReadonlyArray<Token>, start: number): Array<string> => {
  const names: Array<string> = []
  let depth = 0
  let pattern = true
  for (const token of statement.slice(start)) {
    if (token.kind === "punct") {
      if ("([{".includes(token.text) || token.text === "${") depth++
      else if (")]}".includes(token.text)) depth--
      else if (depth === 0 && token.text === "=") pattern = false
      else if (depth === 0 && token.text === ",") pattern = true
    } else if (pattern && token.kind === "word") names.push(token.text)
  }
  return names
}

const wordsOf = (statement: ReadonlyArray<Token>): ReadonlySet<string> =>
  new Set(statement.filter((token) => token.kind === "word").map((token) => token.text))

/**
 * The specifiers a statement imports dynamically, import("x") or require("x"), "?" for one it
 * computes; a method of that name (form.import(x)) is no import.
 */
const loadsOf = (statement: ReadonlyArray<Token>): ReadonlyArray<string> =>
  statement.flatMap((token, at) =>
    token.kind === "word" &&
    (token.text === "import" || token.text === "require") &&
    statement[at - 1]?.text !== "." &&
    statement[at + 1]?.text === "("
      ? [unquote(statement[at + 2]) ?? "?"]
      : [],
  )

const textOf = (statement: ReadonlyArray<Token>): string =>
  statement.map((token) => token.text).join(" ")

/** A module's units from the JavaScript Bun prints for it, or undefined where it can't be read. */
export const unitsOfScript = (js: string): Units | undefined => {
  const all = tokens(js)
  if (all === undefined) return undefined
  const units: Array<Unit> = []
  const bindings = new Map<string, Binding>()
  const starExports: Array<string> = []
  const unit = (statement: ReadonlyArray<Token>, names: ReadonlyArray<string> | undefined) =>
    units.push({
      names,
      words: wordsOf(statement),
      loads: loadsOf(statement),
      text: textOf(statement),
    })
  // A binding's text is what it binds, not its statement's: a name added to the list changes no other.
  const bind = (name: string, binding: Binding) => {
    bindings.set(name, binding)
    units.push({
      names: [name],
      words: new Set(),
      loads: [],
      text: `import ${binding.name} from ${binding.specifier} as ${name}`,
    })
  }
  for (const statement of statements(all)) {
    const [first, second, third] = statement
    const word = (token: Token | undefined, text: string) =>
      token?.kind === "word" && token.text === text
    if (word(first, "import") && second?.text !== "(" && second?.text !== ".") {
      const specifier = fromSpecifier(statement)
      if (specifier === undefined) {
        unit(statement, undefined)
        continue
      }
      let at = 1
      if (second?.kind === "word" && second.text !== "from") {
        bind(second.text, { specifier, name: "default" })
        at = statement[2]?.text === "," ? 3 : 2
      }
      const next = statement[at]
      if (next?.text === "*" && statement[at + 1]?.text === "as") {
        const name = statement[at + 2]?.text ?? "*"
        bind(name, { specifier, name: "*" })
      } else if (next?.text === "{") {
        for (const [name, local] of namedList(statement, at)) {
          bind(local, { specifier, name })
        }
      }
      continue
    }
    if (word(first, "export")) {
      const specifier = fromSpecifier(statement)
      if (second?.text === "*") {
        if (specifier === undefined) unit(statement, undefined)
        else if (word(third, "as")) {
          const name = unquote(statement[3]) ?? statement[3]?.text ?? "*"
          bind(name, { specifier, name: "*" })
        } else starExports.push(specifier)
        continue
      }
      if (second?.text === "{") {
        for (const [name, exported] of namedList(statement, 1)) {
          if (specifier === undefined) {
            units.push({
              names: [exported],
              words: new Set([name]),
              loads: [],
              text: `export ${name} as ${exported}`,
            })
          } else bind(exported, { specifier, name })
        }
        continue
      }
      if (word(second, "default")) {
        const named = declaration(statement, 2)
        unit(statement, ["default", ...(named ?? [])])
        continue
      }
      unit(statement, declaration(statement, 1))
      continue
    }
    unit(statement, declaration(statement, 0))
  }
  return { units, bindings, starExports }
}

/** The names a declaration starting at `start` declares, or undefined for no declaration. */
const declaration = (
  statement: ReadonlyArray<Token>,
  start: number,
): ReadonlyArray<string> | undefined => {
  let at = start
  const text = (offset: number) => {
    const token = statement[at + offset]
    return token?.kind === "word" ? token.text : undefined
  }
  if (text(0) === "const" || text(0) === "let" || text(0) === "var") {
    return declared(statement, at + 1)
  }
  if (text(0) === "async") at++
  if (text(0) === "function") {
    at += statement[at + 1]?.text === "*" ? 2 : 1
    const name = text(0)
    return name === undefined ? [] : [name]
  }
  if (text(0) === "class") {
    const name = text(1)
    return name === undefined || name === "extends" ? [] : [name]
  }
  return undefined
}

const transpilers = new Map<string, Bun.Transpiler>()

/** The loader Bun reads a module's file with, by its extension. */
const loaderOf = (file: string): "ts" | "tsx" | "js" =>
  file.endsWith(".tsx") ? "tsx" : file.endsWith(".ts") ? "ts" : "js"

/** A module's units from its source, or undefined where Bun can't transpile it or it can't be read. */
export const unitsOf = (file: string, source: string): Units | undefined => {
  const loader = loaderOf(file)
  let transpiler = transpilers.get(loader)
  if (transpiler === undefined) {
    transpiler = new Bun.Transpiler({ loader })
    transpilers.set(loader, transpiler)
  }
  try {
    return unitsOfScript(transpiler.transformSync(source))
  } catch {
    return undefined
  }
}

/** A module's change: the names whose units changed, and whether what runs as it loads did. */
export type Change = { readonly names: ReadonlySet<string>; readonly loads: boolean } | "whole"

/** The text of the units declaring each name, and of those that run as the module loads. */
const textsByName = (units: Units): { names: Map<string, string>; loads: string } => {
  const names = new Map<string, string>()
  const loads: Array<string> = []
  for (const unit of units.units) {
    if (unit.names === undefined) loads.push(unit.text)
    else {
      for (const name of unit.names) names.set(name, `${names.get(name) ?? ""}\n${unit.text}`)
    }
  }
  return { names, loads: loads.join("\n") }
}

/** The units of a module that wasn't there: a module new since counts every name it declares. */
export const noUnits: Units = { units: [], bindings: new Map(), starExports: [] }

/** What changed between a module's units before and after; whole where either can't be read. */
export const unitChanges = (before: Units | undefined, after: Units | undefined): Change => {
  if (before === undefined || after === undefined) return "whole"
  if (before.starExports.join("\n") !== after.starExports.join("\n")) return "whole"
  const old = textsByName(before)
  const now = textsByName(after)
  const names = new Set<string>()
  for (const name of new Set([...old.names.keys(), ...now.names.keys()])) {
    if (old.names.get(name) !== now.names.get(name)) names.add(name)
  }
  return { names, loads: old.loads !== now.loads }
}

/**
 * The modules a change reaches: the files whose load it reaches, from `changes`, each changed
 * module's change. `units` holds each module's units (undefined for one that can't be read),
 * `loaded` the modules each module imports statically, by path, `resolve` a specifier of a module
 * to the path it names, and `runners` the modules that run each module by its path, as a test runs
 * bun src/main.ts: a change that reaches anything of the module run reaches them whole.
 */
export const reach = (
  changes: ReadonlyMap<string, Change>,
  units: ReadonlyMap<string, Units | undefined>,
  loaded: ReadonlyMap<string, ReadonlyArray<string>>,
  resolve: (from: string, specifier: string) => string | undefined,
  runners: ReadonlyMap<string, ReadonlyArray<string>> = new Map(),
): ReadonlySet<string> => {
  // The reverse edges: what names a name of a module, and what loads a module.
  const loaders = new Map<string, Array<string>>()
  for (const [file, targets] of loaded) {
    for (const target of targets) push(loaders, target, file)
  }
  const bound = new Map<string, Array<{ file: string; imported: string; local: string }>>()
  const starred = new Map<string, Array<string>>()
  const dynamic = new Map<string, Array<{ file: string; unit: Unit }>>()
  const named = new Map<string, Map<string, Array<Unit>>>()
  for (const [file, module] of units) {
    if (module === undefined) continue
    for (const [name, binding] of module.bindings) {
      const target = resolve(file, binding.specifier)
      if (target !== undefined) push(bound, target, { file, imported: binding.name, local: name })
    }
    for (const specifier of module.starExports) {
      const target = resolve(file, specifier)
      if (target !== undefined) push(starred, target, file)
    }
    const index = new Map<string, Array<Unit>>()
    for (const unit of module.units) {
      for (const word of unit.words) push(index, word, unit)
      for (const specifier of unit.loads) {
        const target = specifier === "?" ? "?" : resolve(file, specifier)
        if (target !== undefined) push(dynamic, target, { file, unit })
      }
    }
    named.set(file, index)
  }
  const names = new Map<string, Set<string>>()
  const loads = new Set<string>()
  const queue: Array<{ file: string; name: string | undefined }> = []
  const markLoad = (file: string) => {
    if (loads.has(file)) return
    loads.add(file)
    queue.push({ file, name: undefined })
  }
  const markName = (file: string, name: string) => {
    const set = names.get(file) ?? new Set<string>()
    names.set(file, set)
    if (set.has(name)) return
    set.add(name)
    queue.push({ file, name })
  }
  const markUnit = (file: string, unit: Unit) => {
    if (unit.names === undefined) markLoad(file)
    else for (const name of unit.names) markName(file, name)
  }
  // Every name it declares, every binding to it and every module re-exporting it, and its loading.
  const wholes = new Set<string>()
  const markWhole = (file: string) => {
    if (wholes.has(file)) return
    wholes.add(file)
    markLoad(file)
    for (const unit of units.get(file)?.units ?? []) markUnit(file, unit)
    for (const { file: importer, local } of bound.get(file) ?? []) markName(importer, local)
    for (const importer of starred.get(file) ?? []) markWhole(importer)
  }
  for (const [file, change] of changes) {
    if (change === "whole") markWhole(file)
    else {
      for (const name of change.names) markName(file, name)
      if (change.loads) markLoad(file)
    }
  }
  for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
    const { file, name } = item
    const users = [...(dynamic.get(file) ?? []), ...(dynamic.get("?") ?? [])]
    for (const user of users) markUnit(user.file, user.unit)
    // A module that runs it by its path, as a test runs bun src/main.ts: whatever it runs, whole.
    for (const runner of runners.get(file) ?? []) markWhole(runner)
    // A module that loads it but can't be read: what it uses of it isn't known.
    for (const loader of loaders.get(file) ?? []) {
      if (units.get(loader) === undefined) markWhole(loader)
    }
    if (name === undefined) {
      for (const loader of loaders.get(file) ?? []) markLoad(loader)
      continue
    }
    for (const unit of named.get(file)?.get(name) ?? []) markUnit(file, unit)
    for (const { file: importer, imported, local } of bound.get(file) ?? []) {
      if (imported === name || imported === "*") markName(importer, local)
    }
    if (name !== "default") {
      for (const importer of starred.get(file) ?? []) markName(importer, name)
    }
  }
  return loads
}

const push = <K, V>(map: Map<K, Array<V>>, key: K, value: V): void => {
  const list = map.get(key)
  if (list === undefined) map.set(key, [value])
  else list.push(value)
}
