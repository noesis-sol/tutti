// The dashboard's Current section (§ 5.1 "How the phases are shown", § 7.2, § 7.11): under its
// `Current` label, a card for each ticket with work under way, in its worker's number order, a
// number the card doesn't show (§ 7.2). A card says its mark (the spinner while the worker works,
// `◼` to merge, `◆` merging, `•` once its turn has ended), its ticket (its Linear issue's key
// beside it, faint, where it links one: the epic tutti-qatu), its status (`steered` beside
// it), how long it has been in its phase, the memory its worker's processes take once the run has
// read it (`1.2 GB`, `? GB` when they can't be found, src/run/load.ts), its title, and its action
// line: the phase's (a merge's step, a recheck), or else the worker's latest action behind `▸`, a
// denied call `notice` for its 10 seconds, blank while it has none: a full card is always 3 lines
// inside its frame, so that it doesn't grow with its first action (tutti-pgl6).
//
// A card is framed `live` while its worker works and `needsYou` when it waits for you, `frame`
// otherwise; the highlighted one, and every card whose worker has a request open, keep their colour,
// bold in the heavy border style. With several of those, `▸` before a title says which the answer
// keys reach. From 120 columns
// the cards go two to a row, a row as tall as its tallest card and a shorter card stretched to it,
// its frame drawn round blank lines, so that the cards meet frame to frame across and down alike, no
// blank line under a card as there is no blank column between two (tutti-5sf0). When the pane can't
// hold a card each, they go one line each in a single compact box, framed `needsYou` when any of
// them waits for you, their tickets, statuses, times and memory lined up as columns, each as wide as
// the widest.
// A card whose worker has a request open grows to show it and its buttons (AttentionCard.tsx).
// With no card, a box with no frame, in the lines a full card takes, says what the run does on its
// first line, in the text's own colour: `picking the next ticket…`, or `stopping…`, or, while the
// end-of-run full check runs, its step, command and time: `setting up the full check: bun install ·
// 12s`, then `full check: scripts/check-full.sh · 1m12s`, the section titled `Completing the run`
// (`Starting the run` for a spec run's checks gate), and the check's bar under it as long as the
// line has room for, up to longestBar (tutti-vxph).
import { memo, useCallback, useMemo } from "react"
import { pad } from "../core/localTime.ts"
import type { CheckFill, CheckShown } from "../run/checking.ts"
import { activityRows } from "../run/phase.ts"
import { type Card, type FullCheckView, isAtWork, type ShownRequest } from "../run/runView.ts"
import type { TicketId } from "../services/Beads.ts"
import { marks, separator } from "../text/marks.ts"
import { attentionInside, attentionLines } from "./AttentionCard.tsx"
import { clickable } from "./click.ts"
import { workerMemory } from "./LoadLine.tsx"
import {
  type Border,
  boxed,
  boxSides,
  cut,
  Line,
  Lines,
  type Look,
  type Segment,
  type Segments,
  sectionLabel,
  seg,
  widthOf,
} from "./line.tsx"
import {
  boxIndent,
  boxPad,
  cardIndent,
  fieldGap,
  markGap,
  spinnerGap,
  wordSpace,
} from "./spacing.ts"
import { filledCells, gaugeCells } from "./TitleLine.tsx"
import type { Theme } from "./theme.ts"
import { lookOf, motionTones } from "./tone.ts"
import { useNow, useSpinner } from "./useRunView.ts"

/** From this many columns the cards go two to a row (§ 7.2). */
export const twoUpWidth = 120

/** The Current label's line. */
export const labelLines = 1

/** The lines inside a full card's frame, but an attention card's: its head, title and action line. */
const fullCardInside = 3

/** A full card's lines, but an attention card's: its frame, head, title and action line. */
const fullCardLines = fullCardInside + 2

/** The lines of the box with no worker in it, as many as a full card's, though it has no frame. */
export const idleLines = fullCardLines

/**
 * The fewest lines the Current section is drawn in: its label and the compact box with only its
 * `+N more` line in it, which the box with no worker, cut to its first lines, fits in too.
 */
export const fewestCurrentLines = labelLines + 3

/** The workers the dashboard keeps Current room for a full card each, as many as the run may have. */
export const keptCards = 6

/** Cards a row in a pane `width` wide: 1, or 2 from 120 columns. */
const acrossOf = (width: number): number => (width >= twoUpWidth ? 2 : 1)

/** How long a card has been in its phase: `42s`, `6m31s`, `1h05m`. */
export const elapsed = (millis: number): string => {
  const seconds = Math.floor(Math.max(0, millis) / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m${pad(seconds % 60)}s`
  return `${Math.floor(minutes / 60)}h${pad(minutes % 60)}m`
}

/**
 * Whether the card's worker waits for you: a request open, the CLI says it needs you, or its
 * ticket is Blocked with its conflict hand-back waiting (§ 4.3).
 */
export const waitsForYou = (card: Card): boolean =>
  card.requests.length > 0 || card.state?._tag === "NeedsYou" || card.phase._tag === "Blocked"

/** The look of a card's status (§ 7.11's Statuses), its tone as RunView worked it out. */
export const statusLook = (card: Card, theme: Theme): Look => lookOf(card.tone, theme)

/**
 * The card's mark: the spinner's frame `spin` while its worker works, else its static mark, ⟳ while
 * it resolves or fixes as its row's.
 */
export const cardMark = (card: Card, theme: Theme, spin: string): Segment =>
  seg(
    card.motion === "spinner" ? spin : marks[card.motion],
    lookOf(motionTones[card.motion], theme),
  )

/** Whether the card's worker works: its spinner turns, or it resolves or fixes at work. */
const runs = (card: Card): boolean =>
  card.motion === "spinner" || (card.motion === "reworking" && isAtWork(card.state))

/** The card's frame: `needsYou` when it waits for you, `live` while its worker works. */
const frameOf = (card: Card, theme: Theme): Look =>
  waitsForYou(card) ? theme.look("needsYou") : runs(card) ? theme.look("live") : theme.look("frame")

/** `steered` beside a status, `emphasis`, when you steered the card's worker. */
const steeredOf = (card: Card, theme: Theme): Segments =>
  card.steered ? [seg(fieldGap), seg("steered", theme.look("emphasis"))] : []

/** A card's ticket: its ID, and its Linear issue's key beside it, faint, where it links one. */
export const ticketSegments = (card: Pick<Card, "label" | "linear">, theme: Theme): Segments => [
  seg(card.label, theme.styles.picked),
  ...(card.linear === undefined ? [] : [seg(` ${card.linear}`, theme.styles.dim)]),
]

/** The cells of a card's first line but its mark: its ticket, status, elapsed time and memory. */
interface HeadCells {
  readonly ticket: Segments
  /** Its status, `steered` beside it. */
  readonly status: Segments
  readonly time: Segments
  /** None before the run has read it. */
  readonly memory: Segments
}

/** The widths of the compact box's columns: the widest ticket, status, time and memory on screen. */
type HeadColumns = { readonly [K in keyof HeadCells]: number }

const noColumns: HeadColumns = { ticket: 0, status: 0, time: 0, memory: 0 }

const cellsOf = (card: Card, theme: Theme, now: number, status: Segments): HeadCells => {
  const { styles } = theme
  return {
    ticket: ticketSegments(card, theme),
    status: [...status, ...steeredOf(card, theme)],
    time: [seg(elapsed(now - card.since), styles.dim)],
    memory: card.memory === undefined ? [] : [seg(workerMemory(card.memory), styles.dim)],
  }
}

/** `cols` widened to hold `cells`. */
const fit = (cols: HeadColumns, cells: HeadCells): HeadColumns => ({
  ticket: Math.max(cols.ticket, widthOf(cells.ticket)),
  status: Math.max(cols.status, widthOf(cells.status)),
  time: Math.max(cols.time, widthOf(cells.time)),
  memory: Math.max(cols.memory, widthOf(cells.memory)),
})

/** The spaces that make `segments` `width` wide; none when they are as wide or wider. */
const padding = (segments: Segments, width: number): Segments => {
  const short = width - widthOf(segments)
  return short > 0 ? [seg(" ".repeat(short))] : []
}

/**
 * A card's first line from its cells and `mark`: its ticket in line with the lines below it, its
 * ticket and status padded to `cols`, and its time and memory right-aligned in them, so that their
 * digits line up with the other lines'.
 */
const headLine = (cells: HeadCells, mark: Segment, cols: HeadColumns): Segments => [
  mark,
  seg(markGap),
  ...cells.ticket,
  ...padding(cells.ticket, cols.ticket),
  seg(fieldGap),
  ...cells.status,
  ...padding(cells.status, cols.status),
  seg(fieldGap),
  ...padding(cells.time, cols.time),
  ...cells.time,
  ...(cells.memory.length === 0 && cols.memory === 0
    ? []
    : [seg(fieldGap), ...padding(cells.memory, cols.memory), ...cells.memory]),
]

/** The card's first line: its mark, ticket, status, elapsed time and memory. */
export const headOf = (
  card: Card,
  theme: Theme,
  now: number,
  spin: string,
  status: Segments,
): Segments => headLine(cellsOf(card, theme, now, status), cardMark(card, theme, spin), noColumns)

/**
 * A check's suite in `look`, the bar `bar` draws for its fill, and the count in `count`, a space
 * between each; the suite's name alone where there is no fill, and nothing where there is neither.
 */
const checkLine = (
  shown: CheckShown,
  look: Look | null,
  count: Look | null,
  bar: (fill: CheckFill) => Segments,
): Segments => {
  const { fill } = shown
  const parts: ReadonlyArray<Segments> = [
    shown.suite === null ? [] : [seg(shown.suite, look)],
    fill === null ? [] : bar(fill),
    fill === null ? [] : [seg(fill.count, count)],
  ]
  return parts
    .filter((part) => part.length > 0)
    .flatMap((part, i) => (i === 0 ? part : [seg(wordSpace), ...part]))
}

/**
 * What a check running says of itself on a card (§ 7.2): the suite it is in, the bar it fills with
 * done over total, and the count beside it, `test ━━━━──── 312/848`, the suite and the count quiet,
 * the bar's filled cells in the text's colour and the rest faint; the estimate from its recent
 * passes where its suite counts nothing, `≈23%`, and the suite's name alone where there is no bar
 * to draw. Nothing where it has said nothing at all.
 */
export const checkSegments = (shown: CheckShown, theme: Theme): Segments => {
  const { dim, quiet } = theme.styles
  return checkLine(shown, quiet, quiet, (fill) => {
    const filled = filledCells(fill.filled, gaugeCells)
    return [
      seg(marks.gaugeFull.repeat(filled)),
      seg(marks.gaugeEmpty.repeat(gaugeCells - filled), dim),
    ]
  })
}

/** The most cells the box with no worker draws a check's bar in: as one bar still, at 180 columns. */
export const longestBar = 48

/** The fewest: in less room the box has the suite and the count alone. */
const shortestBar = 4

/**
 * What the check running says in the box with no worker (§ 7.2), in `room` columns: as
 * checkSegments, its suite in the text's own colour, its bar as long as the room left by the suite
 * and the count, up to longestBar, its filled cells and its count `done`, what the check has got
 * through, and the rest of the bar faint.
 */
export const boxCheckSegments = (shown: CheckShown, theme: Theme, room: number): Segments => {
  const { dim, done } = theme.styles
  // The line's width with a bar of one cell.
  const besides = widthOf(checkLine(shown, null, done, () => [seg(marks.gaugeFull)]))
  return checkLine(shown, null, done, (fill) => {
    const cells = Math.min(room - besides + 1, longestBar)
    if (cells < shortestBar) return []
    const filled = filledCells(fill.filled, cells)
    return [
      seg(marks.gaugeFull.repeat(filled), done),
      seg(marks.gaugeEmpty.repeat(cells - filled), dim),
    ]
  })
}

/** The check running on a card, after its action, `· test ━━━━──── 312/848`; none without one. */
const checkBeside = (card: Card, theme: Theme): Segments => {
  if (card.check === undefined) return []
  const shown = checkSegments(card.check, theme)
  return shown.length === 0 ? [] : [seg(separator, theme.styles.quiet), ...shown]
}

/**
 * The card's action line, quiet: the phase's, else its worker's latest action behind `▸`, a denied
 * one deferred; null for none. While its merge check runs, where it has got to is beside the action
 * (§ 7.2).
 */
export const actionLine = (card: Card, theme: Theme): Segments | null => {
  const { styles } = theme
  const beside = checkBeside(card, theme)
  if (card.action !== null) return [seg(cardIndent), seg(card.action, styles.quiet), ...beside]
  if (card.latest === null) {
    return beside.length === 0 ? null : [seg(cardIndent), ...beside.slice(1)]
  }
  return [
    seg(cardIndent),
    seg(`${marks.latest} ${card.latest.text}`, card.latest.denied ? styles.deferred : styles.quiet),
    ...beside,
  ]
}

/** The lines inside a card: its head, its title, and its action line when it has one. */
export const contentOf = (
  card: Card,
  theme: Theme,
  now: number,
  spin: string,
): ReadonlyArray<Segments> => {
  const head = headOf(card, theme, now, spin, [seg(card.status, statusLook(card, theme))])
  const action = actionLine(card, theme)
  return [head, [seg(cardIndent), seg(card.title)], ...(action === null ? [] : [action])]
}

/**
 * A card's lines `width` wide, `inside` lines between its frame's top and bottom, padded out below
 * with blank lines, the action line's while it has none; heavy when it is highlighted.
 */
export const cardLines = (
  card: Card,
  theme: Theme,
  options: {
    readonly now: number
    readonly spin: string
    readonly width: number
    readonly inside: number
    readonly highlighted: boolean
  },
): ReadonlyArray<Segments> => {
  const content = [...contentOf(card, theme, options.now, options.spin)]
  while (content.length < options.inside) content.push([])
  const border: Border = options.highlighted ? "heavy" : "rounded"
  return boxed(content, options.width, frameOf(card, theme), border)
}

/** A compact line's status: an attention request's row status, `■ allow?` or `■ answer?`. */
const compactStatus = (card: Card, theme: Theme): Segments => {
  const first = card.requests[0]
  if (first === undefined) return [seg(card.status, statusLook(card, theme))]
  const shown = activityRows[first.kind._tag === "Question" ? "answer" : "allow"]
  return [seg(`${marks[shown.mark]} ${shown.word}`, lookOf(shown.tone, theme))]
}

/**
 * A card on one line, for the compact box: its head, its cells padded to `cols`, then its title
 * faint.
 */
const compactLine = (
  card: Card,
  theme: Theme,
  now: number,
  spin: string,
  cols: HeadColumns,
): Segments => [
  ...headLine(
    cellsOf(card, theme, now, compactStatus(card, theme)),
    cardMark(card, theme, spin),
    cols,
  ),
  seg(fieldGap),
  seg(card.title, theme.styles.dim),
]

/** The compact box's left bar on the highlighted card's line: heavy, bold, in the box's colour. */
const heavyBar = (frame: Look) => seg("┃", frame.bold())

/**
 * The cards the compact box has a line for in `lines` lines, its frame included: all of them when
 * they fit, else as many as fit beside a `+N more` line, the highlighted card first, then `framed`,
 * then those waiting for you, then the rest, in their order.
 */
export const compactShown = (
  cards: ReadonlyArray<Card>,
  highlighted: string | null,
  lines: number,
  framed: string | null = null,
): ReadonlyArray<Card> => {
  if (cards.length + 2 <= lines) return cards
  const rank = (card: Card) =>
    card.ticket === highlighted ? 0 : card.ticket === framed ? 1 : waitsForYou(card) ? 2 : 3
  const kept = new Set(
    [...cards].sort((a, b) => rank(a) - rank(b)).slice(0, Math.max(lines - 3, 0)),
  )
  return cards.filter((card) => kept.has(card))
}

/**
 * The compact box's lines `width` wide, a line a card, its ticket, status and time in
 * columns: framed `needsYou` when any of them waits for you, `live` while any works, `frame`
 * otherwise. The highlighted card's line, and `framed`'s, has a heavy left bar. In fewer `lines`
 * than a line each, the cards compactShown leaves out are a `+N more` line at the box's foot.
 */
export const compactLines = (
  cards: ReadonlyArray<Card>,
  theme: Theme,
  options: {
    readonly now: number
    readonly spin: string
    readonly width: number
    /** The highlighted card's ticket. */
    readonly highlighted: string | null
    /** The line of the request the hint names, barred whichever panel has the focus. */
    readonly framed?: string | null
    /** The most lines the box takes, its frame included; as many as it needs when left out. */
    readonly lines?: number
    /** Heavy where the focus is on Current; rounded when left out. */
    readonly border?: Border
  },
): ReadonlyArray<Segments> => {
  const frame = cards.some(waitsForYou)
    ? theme.look("needsYou")
    : cards.some(runs)
      ? theme.look("live")
      : theme.look("frame")
  const framed = options.framed ?? null
  const shown = compactShown(cards, options.highlighted, options.lines ?? cards.length + 2, framed)
  const more = cards.length - shown.length
  // The tickets, statuses and times line up as columns, each as wide as the widest.
  const cols = shown.reduce(
    (widths, card) => fit(widths, cellsOf(card, theme, options.now, compactStatus(card, theme))),
    noColumns,
  )
  const lines = boxed(
    [
      ...shown.map((card) => compactLine(card, theme, options.now, options.spin, cols)),
      ...(more > 0 ? [[seg(`+${more} more`, theme.styles.dim)]] : []),
    ],
    options.width,
    frame,
    options.border ?? "rounded",
  )
  return lines.map((line, i) => {
    const card = shown[i - 1]
    if (card === undefined || (card.ticket !== options.highlighted && card.ticket !== framed)) {
      return line
    }
    return [heavyBar(frame), ...line.slice(1)]
  })
}

/**
 * What the box with no worker in it says at `now`: `stopping…`, else what the end-of-run full check,
 * or a spec run's checks gate, runs and for how long, else `picking the next ticket…`.
 */
export const idleText = (
  stopping: boolean,
  fullCheck: FullCheckView | null,
  now: number,
): string => {
  if (stopping) return "stopping…"
  if (fullCheck === null) return "picking the next ticket…"
  const name = fullCheck.gate === true ? "checks gate" : "full check"
  const what = fullCheck.step === "setup" ? `setting up the ${name}` : name
  return `${what}: ${fullCheck.command}${separator}${elapsed(now - fullCheck.began)}`
}

/** The columns the bar's line has in the box with no worker, `width` wide: past its indents. */
export const underRoom = (width: number): number =>
  width - boxIndent.length - cardIndent.length - boxPad.length

/**
 * The box with no worker in it, saying `text` on its first line: the spinner `live`, its text in
 * the text's own colour, with no frame, so that it doesn't read as a ticket's card, its lines
 * where a frame's would start. It is `lines` lines tall, as tall as a full card unless the pane has
 * fewer lines for it, and never fewer than its text. `under`, the bar of the check running (§ 7.2),
 * goes on the line below, where the box has a line to spare for it.
 */
export const idleBox = (
  text: string,
  theme: Theme,
  spin: string,
  width: number,
  lines: number = idleLines,
  under: Segments = [],
): ReadonlyArray<Segments> => {
  const tall = Math.max(Math.min(lines, idleLines), 1)
  const content: Array<Segments> = [
    [seg(boxIndent), seg(spin, theme.look("live")), seg(spinnerGap), seg(text)],
  ]
  if (under.length > 0 && tall >= 2) content.push([seg(boxIndent), seg(cardIndent), ...under])
  while (content.length < tall) content.push([])
  return content.map((line) => cut(line, width))
}

/**
 * The Current section's title: `Completing the run` while the end-of-run full check runs in its box
 * with no worker, `Starting the run` while a spec run's checks gate does, before its tickets start
 * (§ 4.14), else `Current`.
 */
export const currentTitle = (layout: CardsLayout, fullCheck: FullCheckView | null): string => {
  if (layout._tag !== "Idle" || fullCheck === null) return "Current"
  return fullCheck.gate === true ? "Starting the run" : "Completing the run"
}

/** How the Current section is laid out in `room` lines, `width` wide. */
export type CardsLayout =
  | { readonly _tag: "Idle" }
  | {
      readonly _tag: "Cards"
      /** Cards a row: 1, or 2 from 120 columns. */
      readonly across: number
      /** The lines inside each card but an attention card: 3, its action line blank without one. */
      readonly inside: number
      /**
       * Each row's lines, frames included: its tallest card's, an attention card's own, every card
       * in it drawn as tall.
       */
      readonly rows: ReadonlyArray<number>
    }
  | { readonly _tag: "Compact" }

/** Whether the card grows to show its worker's oldest request: an attention card (§ 7.2). */
export const grows = (card: Card): boolean => card.requests.length > 0

/**
 * The Current section's layout: full cards when they fit `room` lines, else the compact box. A full
 * card is 3 lines inside its frame whether or not it has an action line, so that it keeps its height
 * as actions come and go, but an attention card is as tall as its request needs, and a row as tall
 * as its tallest card, the cards beside it stretched to it.
 */
export const layoutOf = (cards: ReadonlyArray<Card>, width: number, room: number): CardsLayout => {
  if (cards.length === 0) return { _tag: "Idle" }
  const across = acrossOf(width)
  const inside = fullCardInside
  const rows: Array<number> = []
  for (let i = 0; i < cards.length; i += across) {
    const row = cards.slice(i, i + across)
    rows.push(2 + Math.max(...row.map((card) => (grows(card) ? attentionInside(card) : inside))))
  }
  return labelLines + rows.reduce((sum, lines) => sum + lines, 0) <= room
    ? { _tag: "Cards", across, inside, rows }
    : { _tag: "Compact" }
}

/** The lines the Current section takes in `layout`, its label included. */
export const sectionLines = (layout: CardsLayout, count: number): number => {
  switch (layout._tag) {
    case "Idle":
      return labelLines + idleLines
    case "Compact":
      return labelLines + count + 2
    case "Cards":
      return labelLines + layout.rows.reduce((sum, lines) => sum + lines, 0)
  }
}

/**
 * The lines the dashboard keeps for the Current section in a pane `width` wide, from the `slots`
 * workers the run may have, not the cards there are: its label and a full card for each of up to
 * `keptCards` workers, two to a row from 120 columns, and no fewer than a compact line each, a
 * line each for all `cards` too where tickets merging without a worker's slot make them more.
 */
export const keptLines = (width: number, slots: number, cards: number): number => {
  const workers = Math.max(slots, 1)
  const rows = Math.ceil(Math.min(workers, keptCards) / acrossOf(width))
  return Math.max(
    labelLines + rows * fullCardLines,
    sectionLines({ _tag: "Compact" }, Math.max(workers, cards)),
  )
}

/**
 * The box with no worker in it, its spinner turning: it reads the spinner and the clock itself, so
 * that nothing over it is drawn anew ten times a second (tutti-axpo.5).
 */
const IdleBox = ({
  stopping,
  fullCheck,
  theme,
  width,
  lines,
}: {
  readonly stopping: boolean
  readonly fullCheck: FullCheckView | null
  readonly theme: Theme
  readonly width: number
  /** The box's lines: as many as a full card's where the room has them. */
  readonly lines: number
}) => {
  const now = useNow()
  const text = idleText(stopping, fullCheck, now)
  const under =
    stopping || fullCheck?.at === undefined
      ? []
      : boxCheckSegments(fullCheck.at, theme, underRoom(width))
  return <Lines lines={idleBox(text, theme, useSpinner(true), width, lines, under)} />
}

/**
 * The compact box in `lines` lines, its frame included, a click on a card's line opening its worker;
 * its clock and spinner are read here, the spinner while any of its cards works.
 */
const CompactBox = ({
  cards,
  theme,
  width,
  lines,
  highlighted,
  framed,
  border,
  open,
}: {
  readonly cards: ReadonlyArray<Card>
  readonly theme: Theme
  readonly width: number
  readonly lines: number
  readonly highlighted: string | null
  readonly framed: string | null
  readonly border: Border
  readonly open: (ticket: TicketId) => void
}) => {
  const now = useNow()
  const spin = useSpinner(cards.some((card) => card.motion === "spinner"))
  const drawn = compactLines(cards, theme, { now, spin, width, highlighted, framed, lines, border })
  const shown = compactShown(cards, highlighted, lines, framed)
  return drawn.map((line, i) => {
    const card = shown[i - 1]
    return (
      <box
        // biome-ignore lint/suspicious/noArrayIndexKey: the box's lines are drawn anew in order
        key={i}
        height={1}
        {...(card === undefined ? {} : clickable(() => open(card.ticket)))}
      >
        <Lines lines={[line]} />
      </box>
    )
  })
}

/**
 * A card's head between its frame's sides, `width` wide: its clock and spinner tick here, the spinner
 * while its worker works, so that a tick draws this line anew and nothing else of the card.
 */
const CardHead = ({
  card,
  theme,
  width,
  border,
}: {
  readonly card: Card
  readonly theme: Theme
  readonly width: number
  readonly border: Border
}) => {
  const now = useNow()
  const spin = useSpinner(card.motion === "spinner")
  const head = headOf(card, theme, now, spin, [seg(card.status, statusLook(card, theme))])
  return <Line segments={boxSides([head], width, frameOf(card, theme), border)[0] ?? []} />
}

/**
 * A full card `width` wide, an attention card with its request's buttons, drawn anew only when what
 * it shows changes: its lines are worked out then, and only its head (CardHead) ticks.
 */
const CardBox = memo(
  ({
    card,
    theme,
    width,
    inside,
    highlighted,
    pointed,
    focus,
    press,
  }: {
    readonly card: Card
    readonly theme: Theme
    readonly width: number
    /** The lines inside its frame: its row's tallest card's, blank lines padding a shorter one. */
    readonly inside: number
    readonly highlighted: boolean
    /** Has `▸` before its title: the attention card the answer keys reach, among several. */
    readonly pointed: boolean
    readonly focus: number | null
    /** Presses an attention card's button: the same function from one drawing to the next. */
    readonly press: (request: ShownRequest | undefined, index: number) => void
  }) => {
    // The card's lines but its head, which CardHead draws in their place, at the clock's time.
    const lines = useMemo(() => {
      const [now, spin] = [card.since, ""]
      const [head = [], title = []] = contentOf(card, theme, now, spin)
      const pointer = pointed
        ? [seg(`${marks.selected}${cardIndent.slice(marks.selected.length)}`, theme.styles.key)]
        : title.slice(0, 1)
      return grows(card)
        ? attentionLines(card, theme, [head, [...pointer, ...title.slice(1)]], {
            width,
            highlighted,
            focus,
            inside,
          })
        : cardLines(card, theme, { now, spin, width, inside, highlighted })
    }, [card, theme, width, inside, highlighted, pointed, focus])
    const [top, below] = useMemo(() => [lines.slice(0, 1), lines.slice(2)], [lines])
    const pressed = useCallback((index: number) => press(card.requests[0], index), [press, card])
    return (
      <box flexDirection="column" height={lines.length} flexShrink={0}>
        <Lines lines={top} />
        <CardHead
          card={card}
          theme={theme}
          width={width}
          border={highlighted ? "heavy" : "rounded"}
        />
        {/* Only an attention card's buttons have targets to press. */}
        <Lines lines={below} press={pressed} />
      </box>
    )
  },
)

/**
 * The Current section: its label, then the cards as `layout` lays them out. Each card's head, the
 * compact box and the idle box read the shell's clock and spinner (tutti-axpo.5), so that a tick
 * draws them alone; a card is drawn anew whole only when it changes (tutti-rvzn.1).
 */
export const Cards = ({
  cards,
  theme,
  layout,
  width,
  room,
  stopping,
  fullCheck,
  highlighted,
  framed = null,
  focused = false,
  labelLit = false,
  open,
  focusOf,
  press,
}: {
  readonly cards: ReadonlyArray<Card>
  readonly theme: Theme
  readonly layout: CardsLayout
  readonly width: number
  /** The section's lines, its label included: the compact box keeps within them. */
  readonly room: number
  readonly stopping: boolean
  /** What the end-of-run full check runs, for the box with no worker in it; null when it isn't. */
  readonly fullCheck: FullCheckView | null
  /** The highlighted card's ticket. */
  readonly highlighted: string | null
  /** The compact line of the request the hint names, barred whichever panel has the focus. */
  readonly framed?: string | null
  /** The focus is on Current at the top level: every frame in it is drawn heavy, as no card is yet. */
  readonly focused?: boolean
  /** The focus is on Current, at the top level or inside it: its label is lit. */
  readonly labelLit?: boolean
  /** Opens the view of the ticket's worker. */
  readonly open: (ticket: TicketId) => void
  /** The focused button of an attention card. */
  readonly focusOf: (request: ShownRequest | undefined) => number | null
  /** Presses an attention card's button: the same function from one drawing to the next. */
  readonly press: (request: ShownRequest | undefined, index: number) => void
}) => {
  const title = currentTitle(layout, fullCheck)
  const label = <Lines lines={[sectionLabel(title, theme, { lit: labelLit })]} />
  const border: Border = focused ? "heavy" : "rounded"
  switch (layout._tag) {
    case "Idle":
      return (
        <box flexDirection="column" flexShrink={0}>
          {label}
          <IdleBox
            stopping={stopping}
            fullCheck={fullCheck}
            theme={theme}
            width={width}
            lines={room - labelLines}
          />
        </box>
      )
    case "Compact":
      return (
        <box flexDirection="column" flexShrink={0}>
          {label}
          <CompactBox
            cards={cards}
            theme={theme}
            width={width}
            lines={room - labelLines}
            highlighted={highlighted}
            framed={framed}
            border={border}
            open={open}
          />
        </box>
      )
    case "Cards": {
      const rows: Array<ReadonlyArray<Card>> = []
      for (let i = 0; i < cards.length; i += layout.across) {
        rows.push(cards.slice(i, i + layout.across))
      }
      const first = Math.floor(width / layout.across)
      const waiting = cards.filter(grows).length
      return (
        <box flexDirection="column" flexShrink={0}>
          {label}
          {rows.map((row, r) => {
            const tall = layout.rows[r] ?? layout.inside + 2
            return (
              <box key={row[0]?.ticket ?? ""} flexDirection="row" height={tall}>
                {row.map((card, i) => {
                  const w = i === 0 ? first : width - first
                  return (
                    <box
                      key={card.ticket}
                      width={w}
                      height={tall}
                      {...clickable(() => open(card.ticket))}
                    >
                      <CardBox
                        card={card}
                        theme={theme}
                        width={w}
                        inside={tall - 2}
                        highlighted={focused || card.ticket === highlighted || grows(card)}
                        pointed={waiting > 1 && card.ticket === highlighted && grows(card)}
                        focus={focusOf(card.requests[0])}
                        press={press}
                      />
                    </box>
                  )
                })}
              </box>
            )
          })}
        </box>
      )
    }
  }
}
