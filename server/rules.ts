import type { Actor, CaseRecord, Command, HistoryItem, LabCheck, Outreach, Question, QueueRow, Receipt, Review, Report, Stage, Summary, TestItem } from '../shared/api.ts'

export interface Snapshot {
  report: Report
  tests: TestItem[]
  case: CaseRecord
  checks: LabCheck[]
  outreach: Outreach[]
  receipt: Receipt | null
}

export const openCheck = (s: Snapshot) => s.checks.find((c) => c.endedAt === null) ?? null
export const openContact = (s: Snapshot) => s.outreach.find((o) => o.reachedAt === null) ?? null

/** The only place that decides what may be claimed and what is urgent. */
export function summarize(s: Snapshot, now: number): Summary {
  const check = openCheck(s)
  const contact = openContact(s)

  const covered = s.tests.length > 0 && s.tests.every((t) => t.state === 'VERIFIED')
  const reviewed = s.report.review === 'NOT_REQUIRED' || s.report.review === 'COMPLETE'
  const canSayReleased = covered && reviewed && s.receipt !== null && s.case.dispute === null
  const closed = canSayReleased && !check && !contact && s.outreach.some((o) => o.outcome === 'REACHED_RELEASE')

  // A later retry never hides an earlier promise.
  const contactDue = contact && Math.min(contact.nextAttemptAt, contact.promisedFor ?? Infinity)
  const next: Summary['next'] =
    contactDue !== null && (!check || contactDue <= check.dueAt)
      ? { kind: 'CONTACT', owner: s.case.deskOwner, dueAt: contactDue }
      : check && { kind: 'CHECK', owner: check.owner, dueAt: check.dueAt }

  const stage: Stage = s.case.dispute
    ? 'DISPUTED'
    : canSayReleased
      ? 'RELEASED'
      : s.tests.some((t) => t.state === 'REPEAT')
        ? 'REPEAT'
        : !covered
          ? 'REMAINING_WORK'
          : s.report.review === 'REQUIRED'
            ? 'AWAITING_REVIEW_HANDOFF'
            : s.report.review === 'SENT'
              ? 'REVIEW_SENT'
              : s.report.review === 'ACCEPTED'
                ? 'REVIEW_ACCEPTED'
                : 'AWAITING_RELEASE'

  return {
    stage,
    closed,
    canSayReleased,
    urgency: s.case.dispute ? 'DISPUTED' : !next ? 'NONE' : next.dueAt < now ? 'OVERDUE' : next.dueAt === now ? 'DUE' : 'UPCOMING',
    next,
    checkOverdue: check !== null && check.dueAt < now,
    contactOverdue: contactDue !== null && contactDue < now,
    estimatePassed: s.report.estimateAt < now,
    contactAfterDecision: contact !== null && s.case.decisionAt !== null && contact.nextAttemptAt > s.case.decisionAt,
    suggestedWording: wording(stage, contact?.promisedFor ?? null, now),
  }
}

const WORDING: Record<Stage, string> = {
  DISPUTED: 'I need to check the latest information with the lab before I can confirm availability.',
  RELEASED: 'Your report is available through the lab’s usual channel.',
  REPEAT: 'I’m checking with the lab. I can’t confirm availability yet.',
  REMAINING_WORK: 'I’m checking with the lab. I can’t confirm availability yet.',
  AWAITING_REVIEW_HANDOFF: 'Your report still needs review. I can’t confirm availability yet.',
  REVIEW_SENT: 'Your report has been sent for review. I can’t confirm availability yet.',
  REVIEW_ACCEPTED: 'The lab is reviewing your report. I can’t confirm when it will be available yet.',
  AWAITING_RELEASE: 'I’m waiting for the lab to confirm your report. I can’t confirm availability yet.',
}

const clock = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })
const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long' })

/** Mentions a callback time only when the patient has agreed one that is still to come. */
function wording(stage: Stage, promisedFor: number | null, now: number) {
  if (stage === 'RELEASED' || promisedFor === null || promisedFor < now) return WORDING[stage]
  const day = date.format(promisedFor * 1000)
  return `${WORDING[stage]} I’ll update you by ${clock.format(promisedFor * 1000)}${day === date.format(now * 1000) ? '' : ` on ${day}`}.`
}

/** What the verifier has to find out next, given what is already known. */
export function nextQuestion(tests: TestItem[], review: Review): Question {
  if (tests.some((t) => t.state === 'REPEAT')) return 'REPEAT'
  if (tests.some((t) => t.state !== 'VERIFIED')) return 'REMAINING_WORK'
  if (review === 'REQUIRED') return 'REVIEW_HANDOFF'
  if (review === 'SENT') return 'REVIEW_ACCEPTANCE'
  return 'RELEASE'
}

/** The desk can distinguish events only to the minute. */
export const sameMinute = (a: number, b: number) => Math.floor(a / 60) === Math.floor(b / 60)

export const alreadyChased = (history: HistoryItem[], checkId: string, at: number) =>
  history.some((h) => h.action === 'RecordChase' && 'checkId' in h.data && h.data.checkId === checkId && sameMinute(h.occurredAt, at))

export function permitted(s: Snapshot, actor: Actor, now: number, history: HistoryItem[]): Command['type'][] {
  const owner = actor === s.case.deskOwner
  const actions: Command['type'][] = []
  const check = openCheck(s)
  if (owner && check && !s.case.dispute) {
    actions.push('RecordCheck')
    if (check.dueAt <= now && !alreadyChased(history, check.checkId, now)) actions.push('RecordChase')
  }
  if (owner && openContact(s)) actions.push('RecordContact')
  if (!owner && !summarize(s, now).closed) actions.push('AcceptHandover')
  if (!s.case.dispute) actions.push('FlagConflict')
  return actions
}

/** Disputes first, then the earliest obligation, which puts overdue before due and due before later. */
export function byUrgency(a: QueueRow, b: QueueRow) {
  return (
    Number(b.case.dispute !== null) - Number(a.case.dispute !== null) ||
    (a.next?.dueAt ?? Number.MAX_SAFE_INTEGER) - (b.next?.dueAt ?? Number.MAX_SAFE_INTEGER) ||
    a.report.estimateAt - b.report.estimateAt ||
    a.report.orderRef.localeCompare(b.report.orderRef)
  )
}
