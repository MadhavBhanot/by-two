import type { Ack, Actor, Command, CommandOf, ConflictReason, Evidence, ReceiveEvidence, Report, TestItem, TestState } from '../shared/api.ts'
import type { Db, Tx } from './db.ts'
import { Refusal } from './errors.ts'
import { loadCases, loadHistory, REPORT } from './queries.ts'
import { alreadyChased, nextQuestion, openCheck, openContact, sameMinute, summarize, type Snapshot } from './rules.ts'
import { readRun } from './run.ts'

type Writer = Actor | 'SIM'

interface Context<Who = Actor> {
  tx: Tx
  actor: Who
  now: number
  report: Report
  found: Snapshot | undefined
}

/** What goes in the history beside the command itself. */
interface Outcome {
  source: string
  outreachId?: string
  /** Set when the write was accepted but paused the case. */
  warning?: string
  /** Nothing new was learned, so nothing is written. */
  unchanged?: boolean
}

/** One command, one transaction. Any refusal or failure leaves nothing behind. */
export function execute(db: Db, actor: Writer, reportId: string, command: Command | ReceiveEvidence): Promise<Ack> {
  return db.tx((tx) => executeIn(tx, actor, reportId, command))
}

export async function executeIn(tx: Tx, actor: Writer, reportId: string, command: Command | ReceiveEvidence): Promise<Ack> {
  // Holds off a clock change or reset until this command is finished.
  await tx.query('SELECT 1 FROM demo_run FOR SHARE')
  const { runId, now } = await readRun(tx)
  if (command.runId !== runId) {
    throw new Refusal(409, 'RUN_CHANGED', 'The demo was reset. Reload to see the new shift.')
  }

  // Commands on one report queue up here, so the checks below cannot race.
  const [report] = await tx.query<Report>(`SELECT ${REPORT} FROM reports WHERE report_id = $1 FOR UPDATE`, [reportId])
  if (!report) throw new Refusal(404, 'NOT_FOUND', 'This report is not known.')

  const [earlier] = await tx.query<{ same: boolean; ack: Ack }>(
    `SELECT (actor = $2 AND report_id = $3 AND request = $4::jsonb) AS same, ack FROM history WHERE request_id = $1`,
    [command.requestId, actor, reportId, JSON.stringify(command)],
  )
  if (earlier?.same) return earlier.ack
  if (earlier) throw new Refusal(409, 'REQUEST_REUSED', 'This request ID was already used for something else.')

  if (command.expectedVersion !== report.editVersion) {
    throw new Refusal(409, 'STALE', 'Someone else updated this report. Review the latest version and try again.')
  }
  if (command.occurredAt > now) throw new Refusal(422, 'BAD_TIME', 'This time has not happened yet.')

  const [found] = await loadCases(tx, reportId)
  const context = { tx, now, report, found }
  let result: Outcome
  if (command.type === 'ReceiveEvidence') {
    // The one way in for release evidence, and no desk session can reach it.
    if (actor !== 'SIM') throw new Refusal(403, 'NOT_ALLOWED', 'Only the lab can supply release evidence.')
    result = await receiveEvidence({ ...context, actor }, command.data)
  } else {
    if (actor === 'SIM') throw new Refusal(403, 'NOT_ALLOWED', 'The simulator cannot act for the desk.')
    result = await apply({ ...context, actor }, command)
  }
  const { source, outreachId = null, warning, unchanged } = result
  if (unchanged) return { requestId: command.requestId, reportId, runId, editVersion: report.editVersion }
  await owePatientTheRelease(tx, report, now)

  const ack: Ack = { requestId: command.requestId, reportId, runId, editVersion: report.editVersion + 1, ...(warning && { warning }) }
  await tx.query('UPDATE reports SET edit_version = $2 WHERE report_id = $1', [reportId, ack.editVersion])
  await tx.query(
    `INSERT INTO history (request_id, report_id, edit_version, actor, source, action, occurred_at, recorded_at, outreach_id, request, ack)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb)`,
    [command.requestId, reportId, ack.editVersion, actor, source, command.type, command.occurredAt, now, outreachId, JSON.stringify(command), JSON.stringify(ack)],
  )
  return ack
}

function apply(context: Context, command: Command): Promise<Outcome> {
  switch (command.type) {
    case 'RecordHandoff':
      return recordHandoff(context, command)
    case 'RecordCheck':
      return recordCheck(context, command)
    case 'RecordChase':
      return recordChase(context, command)
    case 'RecordContact':
      return recordContact(context, command)
    case 'AcceptHandover':
      return acceptHandover(context, command)
    case 'FlagConflict':
      return flagConflict(context, command)
  }
}

function existing({ found }: Pick<Context, 'found'>): Snapshot {
  if (!found) throw new Refusal(404, 'NOT_FOUND', 'There is no follow-up case for this report.')
  return found
}

/** The case, if this colleague is the one responsible for it. */
function owned(context: Context): Snapshot {
  const found = existing(context)
  if (found.case.deskOwner !== context.actor) {
    throw new Refusal(403, 'NOT_OWNER', `${found.case.deskOwner} owns this case. Take it over first.`)
  }
  return found
}

async function recordHandoff({ tx, actor, now, report, found }: Context, { occurredAt, data }: CommandOf<'RecordHandoff'>) {
  if (data.orderRef !== report.orderRef || data.sampleRef !== report.sampleRef || data.edition !== report.edition) {
    throw new Refusal(422, 'NO_MATCH', 'The order, sample and report do not match. Confirm them with the lab.')
  }
  const { reportId } = report
  if (found) throw new Refusal(409, 'CASE_EXISTS', 'This report already has a follow-up case.')

  const expected = new Set((await tx.query<{ code: string }>('SELECT code FROM test_items WHERE report_id = $1', [reportId])).map((t) => t.code))
  const named = new Set(data.facts.map((f) => f.code))
  if (named.size !== data.facts.length || !named.isSubsetOf(expected)) {
    throw new Refusal(422, 'UNKNOWN_TEST', 'Name each test once, and only tests this report covers.')
  }
  const repeats = data.facts.filter((f) => f.state === 'REPEAT')
  if (repeats.length !== 1 || repeats[0]!.code !== data.affectedCode) {
    throw new Refusal(422, 'UNSUPPORTED', 'A case needs exactly one confirmed repeat, on the affected test.')
  }
  if (data.nextCheckAt <= occurredAt) throw new Refusal(422, 'BAD_TIME', 'The next check must come after the warning.')

  for (const fact of data.facts) {
    await tx.query('UPDATE test_items SET state = $3, confirmed_at = $4, verifier = $5 WHERE report_id = $1 AND code = $2', [
      reportId, fact.code, fact.state, occurredAt, data.verifier,
    ])
  }
  await tx.query(
    `INSERT INTO cases (report_id, affected_code, desk_owner, verifier, opened_at, last_lab_at) VALUES ($1, $2, $3, $4, $5, $5)`,
    [reportId, data.affectedCode, actor, data.verifier, occurredAt],
  )
  const n = report.editVersion + 1
  await tx.query(
    `INSERT INTO lab_checks (check_id, report_id, question, owner, opened_at, due_at) VALUES ($1, $2, 'REPEAT', $3, $4, $5)`,
    [`${reportId}-check-${n}`, reportId, data.verifier, occurredAt, data.nextCheckAt],
  )
  // The desk owes a first call straight away, before anyone has promised a time.
  await tx.query(
    `INSERT INTO outreach (outreach_id, report_id, kind, opened_at, next_attempt_at) VALUES ($1, $2, 'INITIAL', $3, $4)`,
    [`${reportId}-call-${n}`, reportId, occurredAt, now],
  )
  return { source: data.verifier }
}

/** Which states may follow which. Anything else is a contradiction or a second problem. */
const MAY_FOLLOW: Record<TestState, TestState[]> = {
  UNKNOWN: ['BATCH_WAIT', 'VERIFIED'],
  BATCH_WAIT: ['BATCH_WAIT', 'VERIFIED'],
  REPEAT: ['REPEAT', 'VERIFIED'],
  VERIFIED: ['VERIFIED'],
}

function activeCheck(context: Context, checkId: string) {
  const found = owned(context)
  if (found.case.dispute) throw new Refusal(422, 'DISPUTED', 'The lab must settle the conflicting evidence first.')
  const check = openCheck(found)
  if (check?.checkId !== checkId) throw new Refusal(409, 'NOT_OPEN', 'This check has already been answered.')
  return { found, check }
}

/** Only the desk event goes into history. The lab still owes the same answer by the same time. */
async function recordChase(context: Context, { occurredAt, data }: CommandOf<'RecordChase'>): Promise<Outcome> {
  const { check } = activeCheck(context, data.checkId)
  if (occurredAt < check.dueAt) throw new Refusal(422, 'BAD_TIME', 'The lab check was not due at this time.')
  const history = await loadHistory(context.tx, context.report.reportId)
  if (history.some((h) => h.action === 'AcceptHandover' && h.recordedAt > occurredAt)) {
    throw new Refusal(422, 'BAD_TIME', 'This attempt predates the current handover. Check who followed up with the lab.')
  }
  if (alreadyChased(history, check.checkId, occurredAt)) {
    throw new Refusal(409, 'ATTEMPT_EXISTS', 'The desk already tried the lab in that minute. Check the history.')
  }
  return { source: context.actor }
}

async function recordCheck(context: Context, { occurredAt, data }: CommandOf<'RecordCheck'>): Promise<Outcome> {
  const { tx, report } = context
  const { found, check } = activeCheck(context, data.checkId)
  if (occurredAt < found.case.lastLabAt) {
    throw new Refusal(422, 'BAD_TIME', 'The lab has confirmed something more recent. Ask for a current answer.')
  }
  if (data.nextCheckAt <= occurredAt) throw new Refusal(422, 'BAD_TIME', 'The next check must come after this answer.')

  const tests = new Map<string, TestItem>(found.tests.map((t) => [t.code, t]))
  const named = new Set(data.facts.map((f) => f.code))
  if (named.size !== data.facts.length || data.facts.some((f) => !tests.has(f.code))) {
    throw new Refusal(422, 'UNKNOWN_TEST', 'Name each test once, and only tests this report covers.')
  }
  // Check the whole answer before writing any fact. A pause commits, unlike a refusal.
  for (const { code, state } of data.facts) {
    const current = tests.get(code)!
    if (current.confirmedAt !== null && sameMinute(occurredAt, current.confirmedAt) && state !== current.state) {
      return pause(context, found, 'EVIDENCE', data.verifier)
    }
  }
  for (const { code, state } of data.facts) {
    const test = tests.get(code)!
    if (!MAY_FOLLOW[test.state].includes(state)) {
      throw new Refusal(422, 'UNSUPPORTED', `${code} cannot go from ${test.state} to ${state} here. Check with the lab.`)
    }
    // Saying "verified" again must not make the original confirmation look newer.
    if (test.state === 'VERIFIED') continue
    tests.set(code, { ...test, state })
    await tx.query('UPDATE test_items SET state = $3, confirmed_at = $4, verifier = $5 WHERE report_id = $1 AND code = $2', [
      report.reportId, code, state, occurredAt, data.verifier,
    ])
  }

  const current = [...tests.values()]
  if (data.review) {
    const from = data.review === 'SENT' ? 'REQUIRED' : 'SENT'
    if (report.review !== from || current.some((t) => t.state !== 'VERIFIED')) {
      throw new Refusal(422, 'UNSUPPORTED', 'Review can only be sent once every test is verified, and accepted once it was sent.')
    }
    await tx.query('UPDATE reports SET review = $2 WHERE report_id = $1', [report.reportId, data.review])
  }

  await tx.query('UPDATE cases SET last_lab_at = $2 WHERE report_id = $1', [report.reportId, occurredAt])
  await tx.query(`UPDATE lab_checks SET ended_at = $2, outcome = 'ANSWERED' WHERE check_id = $1`, [check.checkId, occurredAt])
  await tx.query(
    'INSERT INTO lab_checks (check_id, report_id, question, owner, opened_at, due_at) VALUES ($1, $2, $3, $4, $5, $6)',
    [`${report.reportId}-check-${report.editVersion + 1}`, report.reportId, nextQuestion(current, data.review ?? report.review), data.verifier, occurredAt, data.nextCheckAt],
  )
  return { source: data.verifier }
}

async function recordContact(context: Context, { occurredAt, data }: CommandOf<'RecordContact'>): Promise<Outcome> {
  const { tx, actor, now, report } = context
  const found = owned(context)
  const contact = openContact(found)
  if (contact?.outreachId !== data.outreachId) throw new Refusal(409, 'NOT_OPEN', 'This call has already been completed.')
  if (occurredAt < contact.openedAt) throw new Refusal(422, 'BAD_TIME', 'This call was not due yet at that time.')
  const outcome = { source: actor, outreachId: contact.outreachId }
  const history = await loadHistory(tx, report.reportId)
  if (history.some((h) => h.action === 'AcceptHandover' && h.recordedAt > occurredAt)) {
    throw new Refusal(422, 'BAD_TIME', 'This call predates your handover. Check who called the patient.')
  }
  const attempts = history.filter((h) => h.action === 'RecordContact' && 'outreachId' in h.data && h.data.outreachId === contact.outreachId)
  const last = attempts[0]
  const failed = data.outcome === 'NO_ANSWER' || data.outcome === 'UNVERIFIED'
  if (last && !failed && occurredAt < last.occurredAt) {
    throw new Refusal(422, 'BAD_TIME', 'A later attempt is already recorded for this call. Check the history before closing it.')
  }

  if (!failed && last && sameMinute(occurredAt, last.occurredAt) && !data.confirmedRetry) {
    throw new Refusal(409, 'CONFIRM_RETRY', 'An unsuccessful attempt is already recorded for this minute. Confirm you reached the patient on a separate call.')
  }

  if (data.outcome === 'REACHED_RELEASE') {
    if (found.case.dispute || !found.receipt || occurredAt < found.receipt.recordedAt) {
      throw new Refusal(422, 'NO_RELEASE', 'The lab had not confirmed this release at the time of the call.')
    }
    await tx.query(`UPDATE outreach SET reached_at = $2, outcome = 'REACHED_RELEASE' WHERE outreach_id = $1`, [contact.outreachId, occurredAt])
    return outcome
  }

  if (data.outcome !== 'REACHED_UPDATE') {
    if (data.nextAttemptAt <= occurredAt) throw new Refusal(422, 'BAD_TIME', 'The next attempt must come after this one.')
    if (attempts.some((h) => sameMinute(occurredAt, h.occurredAt))) {
      throw new Refusal(409, 'ATTEMPT_EXISTS', 'An attempt is already recorded for that minute. Check the call history.')
    }
    // Backfill the attempt into history without replacing a later plan or delaying a release call.
    if ((last && occurredAt < last.occurredAt) || (found.receipt && occurredAt < found.receipt.recordedAt)) return outcome
    // Only the staff plan moves. A promised time stays exactly as agreed.
    await tx.query('UPDATE outreach SET next_attempt_at = $2 WHERE outreach_id = $1', [contact.outreachId, data.nextAttemptAt])
    return outcome
  }

  if (contact.kind === 'FINAL') throw new Refusal(422, 'UNSUPPORTED', 'This call must tell the patient the report was released.')
  await tx.query(`UPDATE outreach SET reached_at = $2, outcome = 'REACHED_UPDATE' WHERE outreach_id = $1`, [contact.outreachId, occurredAt])
  if (data.decisionAt !== undefined) {
    if (data.decisionAt <= occurredAt) throw new Refusal(422, 'BAD_TIME', 'The patient must be leaving after this call.')
    await tx.query('UPDATE cases SET decision_at = $2, decision_known_at = $3 WHERE report_id = $1', [report.reportId, data.decisionAt, occurredAt])
  }
  if (data.nextPromiseAt !== undefined) {
    if (data.nextPromiseAt <= occurredAt) throw new Refusal(422, 'BAD_TIME', 'The promised call must come after this one.')
    await tx.query(
      `INSERT INTO outreach (outreach_id, report_id, kind, opened_at, promised_for, next_attempt_at) VALUES ($1, $2, 'PROMISE', $3, $4, $5)`,
      [`${report.reportId}-call-${report.editVersion + 1}`, report.reportId, occurredAt, data.nextPromiseAt,
        // Once the release is confirmed there is no reason to wait for the agreed time.
        found.receipt ? Math.min(data.nextPromiseAt, now) : data.nextPromiseAt],
    )
  }
  return outcome
}

async function acceptHandover(context: Context, { data }: CommandOf<'AcceptHandover'>): Promise<Outcome> {
  const { tx, actor, report } = context
  const found = existing(context)
  if (summarize(found, context.now).closed) throw new Refusal(409, 'NOT_OPEN', 'This follow-up is closed. Ownership cannot change.')
  const { deskOwner } = found.case
  if (deskOwner === actor) throw new Refusal(422, 'ALREADY_OWNER', 'You already own this case.')
  if (deskOwner !== data.fromOwner) throw new Refusal(409, 'STALE', 'Someone else took over this case first.')
  // Deadlines and the verifier's check are untouched. Only the responsible colleague changes.
  await tx.query('UPDATE cases SET desk_owner = $2 WHERE report_id = $1', [report.reportId, actor])
  return { source: actor }
}

async function flagConflict(context: Context, { data }: CommandOf<'FlagConflict'>): Promise<Outcome> {
  const found = existing(context)
  if (found.case.dispute) throw new Refusal(422, 'DISPUTED', 'This case is already paused for the lab to check.')
  return pause(context, found, data.reason, context.actor)
}

const PAUSED: Record<ConflictReason, string> = {
  IDENTITY: 'The order, sample or report edition does not match.',
  SCOPE: 'The tests covered do not match the expected report.',
  EVIDENCE: 'The lab evidence conflicts with what was confirmed earlier.',
  UNSUPPORTED: 'Something happened that this case cannot represent.',
}

/** Stops every availability claim. Deadlines, history and outstanding calls all stay. */
async function pause({ tx, now, report }: Context<Writer>, found: Snapshot, reason: ConflictReason, source: string): Promise<Outcome> {
  const { reportId } = report
  const n = report.editVersion + 1
  await tx.query('UPDATE cases SET dispute = $2 WHERE report_id = $1', [reportId, reason])
  if (!openCheck(found)) {
    await tx.query(
      `INSERT INTO lab_checks (check_id, report_id, question, owner, opened_at, due_at) VALUES ($1, $2, 'RECONCILE', $3, $4, $4)`,
      [`${reportId}-check-${n}`, reportId, found.case.verifier, now],
    )
  }
  // A call that had to announce the release must not announce it now. The patient is still owed a call.
  await tx.query(`UPDATE outreach SET kind = 'INITIAL' WHERE report_id = $1 AND kind = 'FINAL' AND reached_at IS NULL`, [reportId])
  // The patient was already told it is available, so the desk owes them another call.
  if (!openContact(found) && found.outreach.some((o) => o.outcome === 'REACHED_RELEASE')) {
    await tx.query(
      `INSERT INTO outreach (outreach_id, report_id, kind, opened_at, next_attempt_at) VALUES ($1, $2, 'INITIAL', $3, $3)`,
      [`${reportId}-call-${n}`, reportId, now],
    )
  }
  return { source, warning: PAUSED[reason] }
}

async function receiveEvidence(context: Context<Writer>, evidence: Evidence): Promise<Outcome> {
  const { tx, now, report } = context
  const { reportId } = report
  if (evidence.reportId !== reportId) {
    throw new Refusal(422, 'UNRELATED', `This evidence is about ${evidence.reportId}. It proves nothing about ${reportId}.`)
  }
  const found = existing(context)

  const [replay] = await tx.query(
    `SELECT 1 FROM history WHERE report_id = $1 AND action = 'ReceiveEvidence' AND request->'data' = $2::jsonb`,
    [reportId, JSON.stringify(evidence)],
  )
  if (replay) return { source: evidence.sourceRef, unchanged: true }
  if (found.case.dispute) throw new Refusal(422, 'DISPUTED', 'The lab must settle the conflicting evidence first.')

  const problem = findProblem(found, evidence)
  if (problem) return pause(context, found, problem, evidence.sourceRef)

  // The database checks the review when the receipt is inserted, so it has to be complete first.
  if (report.review !== 'NOT_REQUIRED') await tx.query(`UPDATE reports SET review = 'COMPLETE' WHERE report_id = $1`, [reportId])
  await tx.query(
    `INSERT INTO release_receipts (report_id, edition, order_ref, sample_ref, source_ref, codes, released_at, recorded_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [reportId, evidence.edition, evidence.orderRef, evidence.sampleRef, evidence.sourceRef, evidence.codes, evidence.releasedAt, now],
  )
  await tx.query('UPDATE cases SET last_lab_at = $2 WHERE report_id = $1', [reportId, evidence.releasedAt])
  const check = openCheck(found)
  if (check) {
    await tx.query('UPDATE lab_checks SET ended_at = $2, outcome = $3 WHERE check_id = $1', [
      check.checkId, evidence.releasedAt, check.question === 'RELEASE' ? 'ANSWERED' : 'SUPERSEDED',
    ])
  }
  // Call sooner, but keep any promised time on record.
  await tx.query('UPDATE outreach SET next_attempt_at = LEAST(next_attempt_at, $2) WHERE report_id = $1 AND reached_at IS NULL', [reportId, now])
  return { source: evidence.sourceRef }
}

function findProblem({ report, tests, case: record, receipt }: Snapshot, e: Evidence): ConflictReason | null {
  if (e.edition !== report.edition || e.orderRef !== report.orderRef || e.sampleRef !== report.sampleRef) return 'IDENTITY'
  const codes = new Set(e.codes)
  if (codes.size !== e.codes.length || codes.size !== tests.length || tests.some((t) => !codes.has(t.code))) return 'SCOPE'
  const reviewed =
    report.review === 'NOT_REQUIRED' ||
    // Completion is stronger proof than acceptance, so a missed acceptance does not matter. A review never sent does.
    (['SENT', 'ACCEPTED'].includes(report.review) && e.reviewedAt !== null && e.reviewedAt >= record.lastLabAt && e.reviewedAt <= e.releasedAt)
  const inOrder = e.releasedAt >= record.lastLabAt && tests.every((t) => t.state === 'VERIFIED')
  return receipt || !reviewed || !inOrder ? 'EVIDENCE' : null
}

/** After every write: a confirmed release nobody has told the patient about always has a call waiting. */
async function owePatientTheRelease(tx: Tx, report: Report, now: number) {
  const [s] = await loadCases(tx, report.reportId)
  if (!s || !summarize(s, now).canSayReleased || openContact(s) || s.outreach.some((o) => o.outcome === 'REACHED_RELEASE')) return
  // Owed since the release or the last call, so a call made before this was typed in can still be recorded.
  const since = Math.max(s.receipt!.recordedAt, ...s.outreach.map((o) => o.reachedAt!))
  await tx.query(
    `INSERT INTO outreach (outreach_id, report_id, kind, opened_at, next_attempt_at) VALUES ($1, $2, 'FINAL', $3, $4)`,
    [`${report.reportId}-final-${report.editVersion + 1}`, report.reportId, since, now],
  )
}
