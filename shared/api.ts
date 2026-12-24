import { z } from 'zod'

// Every time in the API is UTC epoch seconds, as stored.
// The limit is the year 2100, which also catches milliseconds sent by mistake.
const time = z.int().positive().max(4_102_444_800)
const ref = z.string().min(1).max(40)

export const sessionInput = z.strictObject({ actor: z.enum(['D1', 'D2']) })
export type Actor = z.infer<typeof sessionInput>['actor']

const envelope = {
  runId: z.uuid(),
  requestId: ref,
  expectedVersion: z.int().min(0),
  /** When it happened, which can be earlier than when it is recorded. */
  occurredAt: time,
}

export const recordHandoff = z.strictObject({
  ...envelope,
  type: z.literal('RecordHandoff'),
  data: z.strictObject({
    orderRef: ref,
    sampleRef: ref,
    edition: z.int().min(1),
    verifier: z.literal('V1'),
    affectedCode: ref,
    /** Only what the verifier actually said. A test left out stays as it was. */
    facts: z
      .array(z.strictObject({ code: ref, state: z.enum(['BATCH_WAIT', 'REPEAT', 'VERIFIED']) }))
      .min(1)
      .max(20),
    nextCheckAt: time,
  }),
})

export const recordCheck = z.strictObject({
  ...envelope,
  type: z.literal('RecordCheck'),
  data: z.strictObject({
    checkId: ref,
    verifier: z.literal('V1'),
    /** Empty means "still waiting", which is a real answer. Use RecordChase for silence. */
    facts: z.array(z.strictObject({ code: ref, state: z.enum(['BATCH_WAIT', 'REPEAT', 'VERIFIED']) })).max(20),
    review: z.enum(['SENT', 'ACCEPTED']).optional(),
    nextCheckAt: time,
  }),
})

/** The desk tried to contact the verifier, but received no new lab facts. */
export const recordChase = z.strictObject({
  ...envelope,
  type: z.literal('RecordChase'),
  data: z.strictObject({ checkId: ref }),
})

export const recordContact = z.strictObject({
  ...envelope,
  type: z.literal('RecordContact'),
  data: z.discriminatedUnion('outcome', [
    z.strictObject({ outreachId: ref, outcome: z.literal('NO_ANSWER'), nextAttemptAt: time }),
    /** Someone answered, but we could not confirm they may hear about this report. */
    z.strictObject({ outreachId: ref, outcome: z.literal('UNVERIFIED'), nextAttemptAt: time }),
    z.strictObject({
      outreachId: ref,
      outcome: z.literal('REACHED_UPDATE'),
      confirmedRetry: z.literal(true).optional(),
      nextPromiseAt: time.optional(),
      decisionAt: time.optional(),
    }),
    z.strictObject({ outreachId: ref, outcome: z.literal('REACHED_RELEASE'), confirmedRetry: z.literal(true).optional() }),
  ]),
})

export const acceptHandover = z.strictObject({
  ...envelope,
  type: z.literal('AcceptHandover'),
  data: z.strictObject({ fromOwner: z.enum(['D1', 'D2']) }),
})

export const flagConflict = z.strictObject({
  ...envelope,
  type: z.literal('FlagConflict'),
  data: z.strictObject({ reason: z.enum(['IDENTITY', 'SCOPE', 'EVIDENCE', 'UNSUPPORTED']) }),
})
export type ConflictReason = z.infer<typeof flagConflict>['data']['reason']

/** Everything a desk colleague can do. Release evidence is deliberately not in this list. */
export const command = z.discriminatedUnion('type', [recordHandoff, recordCheck, recordChase, recordContact, acceptHandover, flagConflict])
export type Command = z.infer<typeof command>
export type CommandOf<T extends Command['type']> = Extract<Command, { type: T }>

/** What the lab's release record says about one report. */
export interface Evidence {
  reportId: string
  edition: number
  orderRef: string
  sampleRef: string
  codes: string[]
  sourceRef: string
  reviewedAt: number | null
  releasedAt: number
}
export interface ReceiveEvidence {
  runId: string
  requestId: string
  expectedVersion: number
  occurredAt: number
  type: 'ReceiveEvidence'
  data: Evidence
}

export const evidenceInput = z.strictObject({
  runId: z.uuid(),
  requestId: ref,
  expectedVersion: z.int().min(0),
  reportId: ref,
  fixtureId: ref,
})
export const advanceInput = z.strictObject({ runId: z.uuid(), to: time })

export interface Ack {
  requestId: string
  reportId: string
  runId: string
  editVersion: number
  /** Saved, but the case is now paused for this reason. */
  warning?: string
}

export interface ApiError {
  error: string
  message: string
}

export type TestState = 'UNKNOWN' | 'BATCH_WAIT' | 'REPEAT' | 'VERIFIED'
export type Review = 'NOT_REQUIRED' | 'REQUIRED' | 'SENT' | 'ACCEPTED' | 'COMPLETE'
export type Question = 'REPEAT' | 'REMAINING_WORK' | 'REVIEW_HANDOFF' | 'REVIEW_ACCEPTANCE' | 'RELEASE' | 'RECONCILE'

export interface Report {
  reportId: string
  orderRef: string
  sampleRef: string
  edition: number
  estimateAt: number
  review: Review
  editVersion: number
}
export interface TestItem {
  code: string
  state: TestState
  confirmedAt: number | null
  verifier: string | null
}
export interface CaseRecord {
  affectedCode: string
  deskOwner: Actor
  verifier: string
  openedAt: number
  lastLabAt: number
  decisionAt: number | null
  decisionKnownAt: number | null
  dispute: ConflictReason | null
}
export interface LabCheck {
  checkId: string
  question: Question
  owner: string
  openedAt: number
  dueAt: number
  endedAt: number | null
  outcome: 'ANSWERED' | 'SUPERSEDED' | null
}
export interface Outreach {
  outreachId: string
  kind: 'INITIAL' | 'PROMISE' | 'FINAL'
  openedAt: number
  promisedFor: number | null
  nextAttemptAt: number
  reachedAt: number | null
  outcome: 'REACHED_UPDATE' | 'REACHED_RELEASE' | null
}
export interface Receipt {
  sourceRef: string
  releasedAt: number
  recordedAt: number
}
export interface HistoryItem {
  requestId: string
  editVersion: number
  actor: string
  source: string
  action: string
  occurredAt: number
  recordedAt: number
  data: Command['data'] | Evidence
  warning: string | null
}

export type Stage =
  | 'DISPUTED'
  | 'RELEASED'
  | 'REPEAT'
  | 'REMAINING_WORK'
  | 'AWAITING_REVIEW_HANDOFF'
  | 'REVIEW_SENT'
  | 'REVIEW_ACCEPTED'
  | 'AWAITING_RELEASE'

export interface Summary {
  stage: Stage
  closed: boolean
  canSayReleased: boolean
  urgency: 'DISPUTED' | 'OVERDUE' | 'DUE' | 'UPCOMING' | 'NONE'
  /** The earliest open obligation. */
  next: { kind: 'CHECK' | 'CONTACT'; owner: string; dueAt: number } | null
  checkOverdue: boolean
  contactOverdue: boolean
  estimatePassed: boolean
  /** The next planned contact falls after the patient has to decide. */
  contactAfterDecision: boolean
  suggestedWording: string
}

export interface QueueRow extends Summary {
  report: Report
  case: CaseRecord
  check: LabCheck | null
  contact: Outreach | null
}
export interface QueueView {
  runId: string
  now: number
  rows: QueueRow[]
}
export interface OrderView {
  runId: string
  now: number
  report: Report
  tests: TestItem[]
  caseStatus: 'NONE' | 'OPEN' | 'CLOSED'
}
export interface CaseView extends QueueRow {
  runId: string
  now: number
  tests: TestItem[]
  checks: LabCheck[]
  outreach: Outreach[]
  receipt: Receipt | null
  history: HistoryItem[]
  /** What the colleague asking may do right now. */
  actions: Command['type'][]
}
