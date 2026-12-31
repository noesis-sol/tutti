// Session lifetime (§ 4.8's Lifetime and Resume limits, § 4.7). A ticket's session's subprocess is
// kept only while the ticket needs it, and lifetime() is § 4.8's table, as phase.ts's phaseFacts
// gives it:
//
// - open while the ticket runs, waits to merge, merges or is handed back, and while it is blocked
//   on a conflict whose hand-back waits for its steered worker (§ 4.3), which you may message,
//   interrupt or release meanwhile;
// - closed, keeping its ID, once it is merged or closed with no change, asked (its turn has ended
//   by then: its worker settled), waits for a merge, is deferred or left for review;
// - open until the run ends when it was set aside after a failed check that may be checked again,
//   since a recheck may hand it a conflict;
// - suspended as the run ends when it stopped the run (the run's end does that).
//
// fit() closes the ticket's session when its phase no longer needs it. It is called wherever a
// ticket leaves a phase with its session open: once its worker's outcome is read (work.ts), and
// once its merge, or the hand-back of its conflicts, is over (mergequeue.ts). A ticket whose part
// in the run is over (merged, closed with no change, deferred, left for review or dropped) has its
// worker ended too: the host forgets it and Transcripts lets go of its memory and files, which a
// run would otherwise hold for every ticket it finished. One asked or waiting for a merge keeps
// its worker, Gone or Closed, for the resume that brings it back.
//
// A session tutti closed may be resumed any number of times: for a hand-back, an answered question,
// the next run. A session that ended unexpectedly (Gone) with its ticket still in progress is
// resumed once per ticket per run and told to carry on; gone again, the run holds with PAUSED
// (settle.ts), and the next run resumes it again. Resuming fails when the ticket has no saved
// session, its worktree is gone, the spawn fails, the transcript is gone, or Claude Code reports a
// startup_failure_reason (cwd_unavailable, …): the ticket is then warned about (WORKER_GONE),
// noted, and dropped, left for review, its record in state.json forgotten. A failure that may pass
// (Claude Code not spawned, or no initialize answer within its limit, as on a machine short of
// memory) is tried once more resumeRetry later; failing again, its ticket is left for review all
// the same, but its record is kept, suspended, for a later run to resume.
import { Data, Duration, Effect, Result, Schema } from "effect"
import { AgentHost, type MessageUuid } from "../agent/AgentHost.ts"
import { detail, type Line, Log, line, Tag, ticketLine } from "../core/log.ts"
import { Beads, type TicketId } from "../services/Beads.ts"
import { EventStream } from "../services/EventStream.ts"
import type { resumedWhy } from "../services/events.ts"
import { Store } from "../services/Store.ts"
import { sleepAwake } from "../services/Wake.ts"
import { leaveForReview } from "./aside.ts"
import type { HandBacks } from "./handback.ts"
import { Ledger } from "./ledger.ts"
import type { Rechecks } from "./mergeShared.ts"
import { factsOf, type Lifetime, type TicketPhase } from "./phase.ts"
import { goneText } from "./told.ts"

/**
 * What the ticket's session is while the ticket is in `phase`; `recheck` says whether a ticket set
 * aside after a failed check may be checked again, `handBackWaits` whether a ticket blocked on its
 * conflict has its hand-back waiting for its steered worker.
 */
export const lifetime = (phase: TicketPhase, recheck = false, handBackWaits = false): Lifetime =>
  factsOf(phase).session(phase, { recheck, handBackWaits })

/**
 * Closes the ticket's session when its phase no longer needs it (§ 4.8), ending its worker when its
 * part in the run is over. `rechecks`, the merge
 * queue's, say whether a ticket set aside after a failed check may be checked again, and
 * `handBacks` whether a blocked ticket's hand-back waits for its steered worker; without them, it
 * may not, and none does.
 */
export const fit = (
  ticket: TicketId,
  rechecks?: Rechecks,
  handBacks?: HandBacks,
): Effect.Effect<void, never, AgentHost | Ledger> =>
  Effect.gen(function* () {
    const host = yield* AgentHost
    const ledger = yield* Ledger
    const phase = (yield* ledger.current).tickets.get(ticket)?.phase
    if (phase === undefined) return
    const recheck =
      rechecks !== undefined &&
      (yield* rechecks.waiting).some((waiting) => waiting.ticket.id === ticket)
    const waits =
      handBacks !== undefined &&
      (yield* handBacks.waiting).some((waiting) => waiting.ticket.id === ticket)
    if (lifetime(phase, recheck, waits) !== "closed") return
    yield* factsOf(phase).over ? host.end(ticket) : host.close(ticket)
  })

/** Why a session is resumed, as the `resumed` record has it. */
export type ResumeWhy = (typeof resumedWhy)[number]

/** The ticket's session couldn't be resumed: why. */
export class ResumeFailed extends Schema.TaggedError<ResumeFailed>()("ResumeFailed", {
  ticket: Schema.String,
  reason: Schema.String,
  /** Whether it failed so on its try again too, a failure that may pass (AgentStartFailed's). */
  transient: Schema.optionalKey(Schema.Boolean),
}) {
  override get message(): string {
    return `${this.ticket}'s session could not be resumed: ${this.reason}`
  }
}

/**
 * How long a resume that failed in a way that may pass waits, counted awake, before it is tried
 * once more: long enough for the memory pressure that held Claude Code's start to ease.
 */
export const resumeRetry: Duration.Duration = Duration.seconds(30)

/** The state.json reason a ticket whose session couldn't be resumed is suspended with, kept. */
export const resumeFailedWhy = "its session could not be resumed"

/** The key of the run's metadata for a ticket that holds its worker's lessons (playbook.ts). */
export const lessonsKey = "playbook_lessons"

/** The key of the run's metadata for a ticket that holds the labels it had as it was started. */
export const labelsKey = "labels"

/** The labels kept under labelsKey, as state.json gives them; none where there are none. */
const labelsOf = (kept: unknown): ReadonlyArray<string> =>
  Array.isArray(kept) ? kept.filter((label) => typeof label === "string") : []

/** A resume of a ticket's session: what it is for, what it is sent, and what its line says. */
export interface Resuming {
  readonly ticket: TicketId
  readonly why: ResumeWhy
  /** What the session is sent, client_composed. */
  readonly message: string
  /** What the RESUMED line starts with. */
  readonly what: Line
}

/**
 * Resumes the ticket's saved session in its worktree for `why`, sending it `message`
 * (client_composed), and records it: the RESUMED line, which starts with `what`, its `resumed`
 * record, and one more resume in state.json. The message's uuid. Fails when the ticket has no saved
 * session or the session doesn't start; a start that failed in a way that may pass is tried once
 * more, resumeRetry later.
 */
export const resume = ({
  ticket,
  why,
  message,
  what,
}: Resuming): Effect.Effect<MessageUuid, ResumeFailed, AgentHost | Store | Log | EventStream> =>
  Effect.gen(function* () {
    const host = yield* AgentHost
    const store = yield* Store
    const logs = yield* Log
    const events = yield* EventStream
    const saved = yield* store.ticket(ticket)
    const session = saved?.session
    const worktree = saved?.worktree
    if (session === undefined || worktree === undefined) {
      return yield* new ResumeFailed({ ticket, reason: "it has no session to resume" })
    }
    // A resumed launch's standing rules are made afresh: a recorded system prompt isn't everywhere.
    const lessons = saved?.metadata[lessonsKey]
    const labels = labelsOf(saved?.metadata[labelsKey])
    const once = host.resume(
      ticket,
      {
        sessionId: session,
        cwd: worktree,
        ...(typeof lessons === "string" ? { lessons } : {}),
        ...(labels.length === 0 ? {} : { labels }),
      },
      { text: message, from: "clientComposed" },
    )
    const uuid = yield* once.pipe(
      Effect.catchTag("AgentStartFailed", (error) =>
        error.transient === true
          ? Effect.andThen(
              logs.write(
                detail`${ticket}'s session ${session} could not be resumed (${error.reason}); trying again in ${Duration.format(resumeRetry)}`,
              ),
              Effect.andThen(sleepAwake(resumeRetry), once),
            )
          : Effect.fail(error),
      ),
      Effect.mapError(
        (error) =>
          new ResumeFailed({
            ticket,
            reason: error.reason,
            ...(error.transient === true ? { transient: true } : {}),
          }),
      ),
    )
    yield* Effect.ignore(store.resumed(ticket))
    const text = ticketLine(
      Tag.resumed,
    )`${what}; resuming its session ${session} (worktree ${worktree})`
    yield* logs.writeWith([text], events.emit({ kind: "resumed", ticket, session, why, text }))
    return uuid
  })

/** How the resume of a session that ended unexpectedly went. */
export type GoneResume = Data.TaggedEnum<{
  /** Resumed and told to carry on: the message's uuid. */
  Resumed: { readonly message: MessageUuid }
  /** It was resumed once in this run already. */
  Spent: Record<never, never>
  /** It couldn't be resumed: why, and whether in a way that may pass (ResumeFailed's). */
  Failed: { readonly reason: string; readonly transient: boolean }
}>

export const GoneResume = Data.taggedEnum<GoneResume>()

/**
 * Resumes the ticket's session, which ended unexpectedly (`why`) with the ticket still in
 * progress, telling it to carry on: once per ticket per run (§ 4.8).
 */
export const resumeGone = (
  ticket: TicketId,
  why: string,
): Effect.Effect<GoneResume, never, AgentHost | Beads | Ledger | Store | Log | EventStream> =>
  Effect.gen(function* () {
    const beads = yield* Beads
    const ledger = yield* Ledger
    if (!(yield* ledger.claimGoneResume(ticket))) return GoneResume.Spent()
    const resumed = yield* Effect.result(
      resume({
        ticket,
        why: "gone",
        message: goneText(ticket),
        what: line`${ticket}'s worker is gone (${why}) with the ticket in progress`,
      }),
    )
    if (Result.isFailure(resumed)) {
      return GoneResume.Failed({
        reason: resumed.failure.reason,
        transient: resumed.failure.transient === true,
      })
    }
    yield* Effect.ignore(
      beads.update(ticket, {
        appendNotes: `tutti: its worker's session ended unexpectedly (${why}) with the ticket still in_progress; the session was resumed and told to carry on.`,
      }),
    )
    return GoneResume.Resumed({ message: resumed.success })
  })

/**
 * Drops the ticket, in progress with its worker gone and its session not resumed (`why`): warned
 * about (WORKER_GONE), noted, and left for review, no longer followed, and forgotten in state.json.
 * One whose resume failed in a way that may pass (`transient`) keeps its record, suspended, so that
 * a later run resumes its session.
 */
export const workerGone = ({
  ticket,
  worktree,
  why,
  transient = false,
}: {
  readonly ticket: TicketId
  readonly worktree: string
  readonly why: string
  readonly transient?: boolean
}): Effect.Effect<void, never, Beads | Ledger | Log | Store> =>
  Effect.gen(function* () {
    const store = yield* Store
    const next = transient
      ? line`its session is kept, and the next run resumes it; or finish it by hand`
      : line`reopen it to run it again (bd update ${ticket} --status open), or finish it by hand`
    yield* leaveForReview(ticket, {
      why: Tag.workerGone,
      detail: "in progress, its worker gone",
      text: ticketLine(
        Tag.workerGone,
      )`${ticket} is in progress, but its worker is gone and its session could not be resumed (${why}); worktree ${worktree} left for review, no longer followed; ${next}`,
    })
    yield* Effect.ignore(
      transient ? store.suspend(ticket, resumeFailedWhy, "Review") : store.remove(ticket),
    )
  })
