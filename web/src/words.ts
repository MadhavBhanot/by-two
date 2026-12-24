import type { CaseView, CommandOf, ConflictReason, Evidence, HistoryItem, Outreach, Question, QueueRow, Review, Stage, TestState } from '../../shared/api.ts'

const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })
const dayMonth = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })
export const day = (t: number) => dayMonth.format(t * 1000)
/** A time on any other day names its date, so a call tomorrow never looks like one today. */
// shortcut: the usual day is the synthetic 22 Dec. Use the shift's own date before using real ones.
export const clock = (t: number) => (day(t) === '22 Dec' ? '' : `${day(t)} `) + hhmm.format(t * 1000)

const STAGE: Record<Stage, string> = {
  DISPUTED: 'Evidence in dispute',
  RELEASED: 'Release confirmed',
  REPEAT: 'Repeat outstanding',
  REMAINING_WORK: 'Tests outstanding',
  AWAITING_REVIEW_HANDOFF: 'Review handoff unconfirmed',
  REVIEW_SENT: 'Sent for review',
  REVIEW_ACCEPTED: 'Review accepted',
  AWAITING_RELEASE: 'Awaiting release',
}

/** Takes back every claim of availability while the page cannot be sure it is current. */
export function withheld<T extends QueueRow>(row: T): T {
  return { ...row, canSayReleased: false, suggestedWording: '' }
}

/** The server never sends RELEASED without canSayReleased, so that pair means the claim was withheld. */
export const stageText = ({ stage, canSayReleased }: QueueRow) =>
  stage === 'RELEASED' && !canSayReleased ? 'Release needs a fresh check' : STAGE[stage]

export const TEST_STATE: Record<TestState, string> = {
  UNKNOWN: 'No confirmed update',
  BATCH_WAIT: 'Waiting for batch',
  REPEAT: 'Needs a repeat',
  VERIFIED: 'Verified',
}

export const REVIEW: Record<Review, string> = {
  NOT_REQUIRED: 'Not needed',
  REQUIRED: 'Handoff unconfirmed',
  SENT: 'Sent, not yet accepted',
  ACCEPTED: 'Accepted by the doctor',
  COMPLETE: 'Complete',
}

export const QUESTION: Record<Question, string> = {
  REPEAT: 'Is the repeat verified?',
  REMAINING_WORK: 'Are the remaining tests verified?',
  REVIEW_HANDOFF: 'Has the report gone for review?',
  REVIEW_ACCEPTANCE: 'Has the doctor accepted the review?',
  RELEASE: 'Has this report been released?',
  RECONCILE: 'Which record is right?',
}

export const CONFLICT: Record<ConflictReason, string> = {
  IDENTITY: 'The order, sample or edition',
  SCOPE: 'The tests covered',
  EVIDENCE: 'What the lab confirmed earlier',
  UNSUPPORTED: 'Something else',
}

/** "5 min overdue", "due now" or null while there is still time. */
export function lateness(dueAt: number, now: number) {
  if (dueAt > now) return null
  return dueAt === now ? 'due now' : `${minutesLate(dueAt, now)} overdue`
}

export function minutesLate(dueAt: number, t: number) {
  const minutes = Math.ceil((t - dueAt) / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

/** A release brings the internal call forward. Only an agreed deadline can become a missed promise. */
export function callNow({ canSayReleased, contact }: QueueRow, now: number): boolean {
  return canSayReleased && contact !== null && contact.nextAttemptAt <= now &&
    (contact.promisedFor === null || contact.promisedFor > now)
}

/** The large sentence: who, what, and how late. The last part is set in italic. */
export function headline(row: QueueRow, now: number): [string, string] {
  const { case: { dispute, deskOwner }, next, closed, contact } = row
  if (dispute) return ['The lab evidence is', 'in dispute']
  if (closed) return ['This follow-up is', 'closed']
  if (!next) return ['No check or call is', 'open']
  if (callNow(row, now)) return [`${deskOwner} should call the patient`, 'now']
  // Once the desk can act on a call, a silent lab must not bury the retry.
  if (contact && contact.nextAttemptAt <= now) {
    if (contact.promisedFor && contact.promisedFor > now) {
      return [`${deskOwner}’s planned retry is`, lateness(contact.nextAttemptAt, now)!]
    }
    return [`${deskOwner}’s patient call is`, lateness(contact.promisedFor ?? contact.nextAttemptAt, now)!]
  }
  if (next.kind === 'CONTACT' && contact?.promisedFor && contact.nextAttemptAt < contact.promisedFor) {
    return [`${deskOwner} should retry the call`, `at ${clock(contact.nextAttemptAt)}`]
  }
  const what = next.kind === 'CHECK' ? 'lab check' : 'patient call'
  const late = lateness(next.dueAt, now)
  return late ? [`${next.owner}’s ${what} is`, late] : [`${next.owner}’s ${what} is due`, `by ${clock(next.dueAt)}`]
}

/** Badge for the large time on the card. A separate line shows the desk's own plan. */
export function contactNote(contact: Outreach, now: number) {
  const { promisedFor, nextAttemptAt, openedAt } = contact
  if (promisedFor === null) return lateness(nextAttemptAt, now) ?? 'No time promised yet'
  const late = lateness(promisedFor, now)
  if (late) return `Promise ${late}`
  return `Promised at ${clock(openedAt)}`
}

/** Keep the retry visible, even if the original promise has already been missed. */
export function attemptNote(view: CaseView, now: number): string | null {
  const { contact, receipt } = view
  if (!contact) return null
  const { nextAttemptAt, promisedFor } = contact
  if (callNow(view, now) && receipt && nextAttemptAt === receipt.recordedAt) {
    return `Call now · released ${clock(receipt.releasedAt)}`
  }
  if (!promisedFor || promisedFor === nextAttemptAt) return null
  const late = lateness(nextAttemptAt, now)
  return `Retry ${clock(nextAttemptAt)}${late ? ` · ${late}` : ''}`
}

/** One plain sentence for a line of history. */
export function describe(item: HistoryItem, outreach: Outreach[]): string {
  const { actor, source } = item
  switch (item.action) {
    case 'RecordHandoff': {
      const { facts, nextCheckAt } = item.data as CommandOf<'RecordHandoff'>['data']
      return `${source} warned ${actor}. ${facts.map(fact).join(', ')}. Next check by ${clock(nextCheckAt)}.`
    }
    case 'RecordChase':
      return `${actor} tried the lab, no reply. The original check stays open.`
    case 'RecordCheck': {
      if (item.warning) return `${actor} logged conflicting lab information. ${item.warning}`
      const { facts, review, nextCheckAt } = item.data as CommandOf<'RecordCheck'>['data']
      const news = [...facts.map(fact), ...(review ? [review === 'SENT' ? 'report sent for review' : 'review accepted by the doctor'] : [])]
      return `${source} told ${actor}: ${news.join(', ') || 'still waiting'}. Next check by ${clock(nextCheckAt)}.`
    }
    case 'RecordContact': {
      const data = item.data as CommandOf<'RecordContact'>['data']
      if (data.outcome === 'NO_ANSWER') return `${actor} called, no answer. Next try ${clock(data.nextAttemptAt)}.`
      if (data.outcome === 'UNVERIFIED') return `${actor} called but could not confirm who answered. Next try ${clock(data.nextAttemptAt)}.`
      const promised = outreach.find((o) => o.outreachId === data.outreachId)?.promisedFor ?? null
      const late = promised !== null && item.occurredAt > promised ? ` ${minutesLate(promised, item.occurredAt)} after the promised ${clock(promised)}.` : ''
      if (data.outcome === 'REACHED_RELEASE') return `${actor} told the patient the report is available.${late}`
      const next = data.nextPromiseAt ? ` Promised a call by ${clock(data.nextPromiseAt)}.` : ' No further call agreed.'
      return `${actor} gave the patient an update.${late}${next}${data.decisionAt ? ` Patient leaves ${clock(data.decisionAt)}.` : ''}`
    }
    case 'AcceptHandover':
      return `${actor} took over from ${(item.data as CommandOf<'AcceptHandover'>['data']).fromOwner}.`
    case 'FlagConflict':
      return `${actor} paused the case. ${item.warning}`
    case 'ReceiveEvidence': {
      const { sourceRef, releasedAt } = item.data as Evidence
      return item.warning ? `Lab record ${sourceRef} paused the case. ${item.warning}` : `The lab released the report at ${clock(releasedAt)}. Record ${sourceRef}.`
    }
    default:
      return item.action
  }
}

const fact = ({ code, state }: { code: string; state: TestState }) => `${code} ${TEST_STATE[state].toLowerCase()}`

/** What the stage button does next, for whoever is looking at it. */
export function nextAction({ case: record, next, check, contact, checkOverdue, closed }: QueueRow, actor: string, now: number) {
  if (closed) return null
  if (record.deskOwner !== actor) return { does: 'handover', label: `Take over from ${record.deskOwner}` } as const
  if (check && next?.kind === 'CHECK' && !record.dispute && !(contact && contact.nextAttemptAt <= now)) {
    return { does: 'check', label: checkOverdue ? `Follow up with ${check.owner}` : `Record ${check.owner}’s answer` } as const
  }
  return contact && ({ does: 'contact', label: 'Record the call' } as const)
}

/** Only show a chase for the check that is still open. */
export function lastChase({ history, check }: CaseView) {
  if (!check) return null
  const last = history.find((h) => h.action === 'RecordChase' && 'checkId' in h.data && h.data.checkId === check.checkId)
  return last ? `${clock(last.occurredAt)} ${last.actor} tried ${check.owner}, no reply.` : null
}

/** Backfilled attempts must never displace the latest call. */
export function lastContact({ history, outreach }: CaseView) {
  const last = history.reduce<HistoryItem | undefined>((found, event) => {
    if (event.action !== 'RecordContact') return found
    if (!found || event.occurredAt > found.occurredAt ||
      (event.occurredAt === found.occurredAt && event.editVersion > found.editVersion)) return event
    return found
  }, undefined)
  return last ? `${clock(last.occurredAt)} ${describe(last, outreach).split('. ')[0]!.replace(/\.$/, '')}.` : 'Nobody has called the patient yet.'
}

const isoDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' })
/** What a time field accepts: 13:50, 9:05 or 1350. */
export const TIME_PATTERN = '([01]?[0-9]|2[0-3]):?[0-5][0-9]'

/** A typed time on the lab day of `now`, or the day after. The field's pattern has already checked its shape. */
export function parseTime(text: string, now: number, tomorrow = false) {
  const digits = text.trim().replace(':', '').padStart(4, '0')
  return Date.parse(`${isoDay.format(now * 1000)}T${digits.slice(0, 2)}:${digits.slice(2)}:00+05:30`) / 1000 + (tomorrow ? 86_400 : 0)
}
