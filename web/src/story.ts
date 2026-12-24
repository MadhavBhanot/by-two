import type { CaseView, CommandOf, HistoryItem, OrderView } from '../../shared/api.ts'
import type { TestCode } from '../../shared/tests.ts'
import type { CommandArgs } from './client.ts'
import type { Speaker } from './Person.tsx'
import { clock, parseTime } from './words.ts'

export type StoryName = 'main' | 'missed'
type FactState = CommandOf<'RecordHandoff'>['data']['facts'][number]['state']

export interface Moment {
  time: string
  who: Speaker
  /** Two or three words for the story line. */
  label: string
  /** What is going on, for someone who has never seen a lab. */
  title: string
  /** Read aloud or imagined by the reviewer, who then enters it as the desk would. */
  says: string
  task: string
  /** What to notice once it is done. */
  after: string
  /** What the history shows once the task is done. It also names the control to point at. */
  does: 'RecordHandoff' | 'RecordContact' | 'RecordCheck' | 'AcceptHandover' | 'ReceiveEvidence'
  /** What "Do it for me" enters: the same things the desk would type. */
  facts?: Partial<Record<TestCode, FactState>>
  review?: 'SENT' | 'ACCEPTED'
  outcome?: 'REACHED_UPDATE' | 'REACHED_RELEASE' | 'NO_ANSWER'
  /** The next check, promise or attempt. */
  next?: string
  leaves?: string
  /** Everything from here on belongs to the other desk tab. */
  desk?: 'D2'
}

const DEPARTURE = '15:00'
const OPENING: Moment[] = [
  {
    time: '13:10', who: 'lab', does: 'RecordHandoff', label: 'Lab warns you',
    title: 'The lab warns of a likely delay',
    says: 'About order L-042: the liver test is verified, vitamin D is waiting for its batch, and the thyroid test needs a repeat. I’ll check again by 13:50.',
    task: 'Find order L-042 and write down what the lab said.',
    after: 'V1 will check by 13:50. You owe the patient a call. No callback time is agreed yet.',
    facts: { LFT: 'VERIFIED', VITD: 'BATCH_WAIT', TSH: 'REPEAT' }, next: '13:50',
  },
  {
    time: '13:20', who: 'patient', does: 'RecordContact', label: 'You call',
    title: 'You call the patient before they set out',
    says: 'Thanks for telling me. I have to leave at 15:00. Please call me again by 14:30.',
    task: 'Record the update, the 14:30 callback and the 15:00 departure.',
    after: 'Both cards now show who owes what, and by when.',
    outcome: 'REACHED_UPDATE', next: '14:30', leaves: DEPARTURE,
  },
]

export const STORIES: Record<StoryName, Moment[]> = {
  main: [
    ...OPENING,
    {
      time: '13:50', who: 'lab', does: 'RecordCheck', label: 'You check back',
      title: 'You check back with the lab, as agreed',
      says: 'Vitamin D is verified. The thyroid test still needs its repeat. I’ll check again by 14:10.',
      task: 'Record the lab’s answer.',
      after: 'One test is still open, so the lab owes you another answer by 14:10.',
      facts: { VITD: 'VERIFIED', TSH: 'REPEAT' }, next: '14:10',
    },
    {
      time: '14:10', who: 'lab', does: 'RecordCheck', label: 'Tests done',
      title: 'Every test is done. The report still isn’t out',
      says: 'The thyroid test is verified, and the report has been sent for review. I’ll check by 14:20 that the doctor accepted it.',
      task: 'Record the lab’s answer.',
      after: 'Every test says “Verified”, yet the release is still locked. That is on purpose.',
      facts: { TSH: 'VERIFIED' }, review: 'SENT', next: '14:20',
    },
    {
      time: '14:20', who: 'lab', does: 'RecordCheck', label: 'Doctor reads it',
      title: 'A doctor is reading the report',
      says: 'The doctor accepted the review. I’ll check for the release by 14:50.',
      task: 'Record the lab’s answer.',
      after: 'You still can’t say “ready”, and the suggested words don’t either.',
      review: 'ACCEPTED', next: '14:50',
    },
    {
      time: '14:25', who: 'patient', does: 'RecordContact', label: 'You call again',
      title: 'You keep your promise and call again',
      says: 'Still under review? Then please call me again by 14:55.',
      task: 'Record the update and the new 14:55 callback.',
      after: 'You called five minutes early. The next promise is 14:55, just before they leave.',
      outcome: 'REACHED_UPDATE', next: '14:55',
    },
    {
      time: '14:45', who: 'lab', does: 'ReceiveEvidence', label: 'Proof arrives',
      title: 'The lab’s computer can now prove the report is out',
      says: 'Here is the release record. Only the lab can send one.',
      task: 'Play the lab’s computer. Try another patient’s record first, then the right one.',
      after: 'Now, and only now, the desk may say “available”.',
    },
    {
      time: '14:48', who: 'patient', does: 'RecordContact', label: 'Final call',
      title: 'You tell the patient, before they leave',
      says: 'Thank you, I’ll get it before I leave.',
      task: 'Record the call: you told them it is available.',
      after: 'L-042 closed after the lab confirmed release and the desk told the patient.',
      outcome: 'REACHED_RELEASE',
    },
  ],
  missed: [
    ...OPENING,
    {
      time: '13:55', who: 'desk', does: 'AcceptHandover', desk: 'D2', label: 'Lab goes quiet',
      title: 'The lab went quiet, just as your shift ends',
      says: 'The lab was meant to check by 13:50. I’m D2, and I’m taking over from D1.',
      task: 'You are D2 now. Take the case over from D1.',
      after: 'New owner, same two deadlines. Nothing was lost in the shift change.',
    },
    {
      time: '14:30', who: 'patient', does: 'RecordContact', desk: 'D2', label: 'No answer',
      title: 'You call on time. Nobody picks up',
      says: 'Ring, ring… no answer.',
      task: 'Press “Record a call” under “Patient call”. No answer, try again at 14:36.',
      after: 'Trying is not reaching, so the promise stays open.',
      outcome: 'NO_ANSWER', next: '14:36',
    },
    {
      time: '14:36', who: 'patient', does: 'RecordContact', desk: 'D2', label: 'You get through',
      title: 'You get through, six minutes late',
      says: 'Sorry, I missed you. Please call me again by 14:55.',
      task: 'Record the update and the new 14:55 callback.',
      after: 'The history keeps the six minutes. The lab still owes an answer.',
      outcome: 'REACHED_UPDATE', next: '14:55',
    },
  ],
}

/** The desk uses the same commands as the guide. The case may have changed since the step was drawn. */
export function entryFor(m: Moment, target: OrderView | CaseView, now: number): CommandArgs {
  const at = (time: string) => parseTime(time, now)
  const facts = Object.entries(m.facts ?? {}).map(([code, state]) => ({ code: code as TestCode, state }))
  const changed = new Error('This step no longer applies to L-042.')
  if (target.report.reportId !== 'R-042' || now !== target.now || now !== at(m.time)) throw changed
  if (!('case' in target)) {
    if (m.does !== 'RecordHandoff' || target.caseStatus !== 'NONE') throw changed
    const { orderRef, sampleRef, edition } = target.report
    return ['RecordHandoff', now, { orderRef, sampleRef, edition, verifier: 'V1', affectedCode: 'TSH', facts, nextCheckAt: at(m.next!) }]
  }
  if (m.does === 'ReceiveEvidence' || target.case.dispute || !target.actions.includes(m.does)) throw changed
  if (m.does === 'AcceptHandover') return [m.does, now, { fromOwner: target.case.deskOwner }]
  if (m.does === 'RecordCheck' && target.check) {
    return [m.does, now, { checkId: target.check.checkId, verifier: 'V1', facts, ...(m.review && { review: m.review }), nextCheckAt: at(m.next!) }]
  }
  if (m.does !== 'RecordContact' || !target.contact) throw changed
  const { outreachId } = target.contact
  if (m.outcome === 'NO_ANSWER') return ['RecordContact', now, { outreachId, outcome: m.outcome, nextAttemptAt: at(m.next!) }]
  if (m.outcome === 'REACHED_RELEASE') {
    if (!target.canSayReleased) throw changed
    return ['RecordContact', now, { outreachId, outcome: m.outcome }]
  }
  return ['RecordContact', now, {
    outreachId, outcome: 'REACHED_UPDATE', nextPromiseAt: at(m.next!), ...(m.leaves && { decisionAt: at(m.leaves) }),
  }]
}

/** Check the resulting record. Selecting the right control by itself proves nothing. */
function matches(m: Moment, item: HistoryItem, view: CaseView): boolean {
  const at = (time: string) => parseTime(time, view.case.openedAt)
  const actor = m.does === 'ReceiveEvidence' ? 'SIM' : m.desk ?? 'D1'
  if (item.action !== m.does || item.warning || item.actor !== actor || item.occurredAt !== at(m.time)) return false
  switch (m.does) {
    case 'RecordHandoff':
    case 'RecordCheck': {
      const data = item.data as CommandOf<'RecordHandoff' | 'RecordCheck'>['data']
      if (data.nextCheckAt !== at(m.next!) || data.verifier !== 'V1') return false
      if ('affectedCode' in data && (data.orderRef !== 'L-042' || data.affectedCode !== 'TSH')) return false
      if (('review' in data ? data.review : undefined) !== m.review) return false
      // An unmentioned repeat on the second check is still outstanding.
      return data.facts.every(f => m.facts?.[f.code as TestCode] === f.state) &&
        Object.entries(m.facts ?? {}).every(([code, state]) =>
          (state === 'REPEAT' && m.does === 'RecordCheck') || data.facts.some(f => f.code === code && f.state === state))
    }
    case 'RecordContact': {
      const data = item.data as CommandOf<'RecordContact'>['data']
      if (data.outcome !== m.outcome) return false
      if (data.outcome === 'REACHED_RELEASE') return view.closed && view.canSayReleased
      if (data.outcome === 'NO_ANSWER') return data.nextAttemptAt === at(m.next!)
      return data.outcome === 'REACHED_UPDATE' && data.nextPromiseAt === at(m.next!) &&
        (m.leaves ? data.decisionAt === at(m.leaves) : data.decisionAt === undefined || data.decisionAt === at(DEPARTURE))
    }
    case 'AcceptHandover':
      return (item.data as CommandOf<'AcceptHandover'>['data']).fromOwner === 'D1'
    case 'ReceiveEvidence':
      return view.canSayReleased && view.receipt?.sourceRef === item.source && view.receipt.releasedAt === item.occurredAt
  }
}

/** Only a matching prefix may advance the clock. Valid desk work can take a different path. */
export function storyProgress(story: StoryName, target: OrderView | CaseView): {
  count: number
  issue: string
  retryAt?: number
} {
  const { current } = momentAt(story, target.now)
  const moments = STORIES[story]
  const step = moments.indexOf(current)
  let count = 0
  const pause = (issue: string, retryAt?: number) => ({ count, issue, retryAt })
  if (target.report.reportId !== 'R-042' || target.report.orderRef !== 'L-042') return pause('The guide is for L-042 only.')
  if ('case' in target) {
    const events = target.history.filter(h => h.action !== 'RecordChase')
    for (const item of events.toReversed()) {
      const expected = moments[count]
      if (!expected || !matches(expected, item, target)) break
      count++
    }
    if (target.case.dispute) return pause('The lab must settle the disputed evidence. Availability is unconfirmed.')
    if (events.length !== count) {
      const last = events[0]
      if (last?.action === 'RecordContact') {
        const call = last.data as CommandOf<'RecordContact'>['data']
        if (call.outcome === 'NO_ANSWER' || call.outcome === 'UNVERIFIED') {
          const why = call.outcome === 'NO_ANSWER' ? 'No answer.' : 'Recipient unconfirmed.'
          const retry = target.contact?.nextAttemptAt ?? call.nextAttemptAt
          const canAdvance = retry > target.now && retry <= parseTime('23:59', target.now)
          const plan = retry > target.now ? `Next try ${clock(retry)}.` : 'Record the next call when it happens.'
          return pause(`${why} The call is still open. ${plan}`, canAdvance ? retry : undefined)
        }
        if (call.outcome === 'REACHED_RELEASE' && target.closed && target.canSayReleased &&
            current.outcome === 'REACHED_RELEASE' && count === step) {
          // A successful retry can close the actual case later than the scripted final call.
          return { count: moments.length, issue: '' }
        }
        if (call.outcome === 'REACHED_UPDATE') {
          if (!call.nextPromiseAt) return pause('Update saved without a new promise. The story needs an agreed callback.')
          return pause('The agreed callback or departure differs from the story. Your entry is saved.')
        }
      }
      if (last?.action === 'RecordHandoff' || last?.action === 'RecordCheck') {
        return pause('The saved lab facts or check time differ from the story. Keep the actual record.')
      }
      return pause('The case took a different path. Check its history before continuing.')
    }
  }
  const day = 'case' in target ? target.case.openedAt : target.now
  if (count < step || count > step + 1 || target.now !== parseTime(current.time, day)) return pause('This clock and history don’t match the selected story. Switch back or restart.')
  return { count, issue: '' }
}

/** The moment the clock has reached, and the one after it. */
export function momentAt(story: StoryName, now: number) {
  const moments = STORIES[story]
  const next = moments.findIndex((m) => parseTime(m.time, now) > now)
  return { current: moments.at(next === -1 ? -1 : Math.max(next - 1, 0))!, next: moments[next] }
}
