import type { Actor, CaseRecord, CaseView, HistoryItem, LabCheck, OrderView, Outreach, QueueRow, QueueView, Receipt, Report, TestItem } from '../shared/api.ts'
import type { Db, Tx } from './db.ts'
import { Refusal } from './errors.ts'
import { byUrgency, openCheck, openContact, permitted, summarize, type Snapshot } from './rules.ts'
import { readRun } from './run.ts'

export const REPORT = `report_id AS "reportId", order_ref AS "orderRef", sample_ref AS "sampleRef", edition,
  estimate_at AS "estimateAt", review, edit_version AS "editVersion"`
const TEST = `code, state, confirmed_at AS "confirmedAt", verifier`

type Keyed<T> = T & { reportId: string }

/** Every read inside sees the same moment. */
function snapshot<T>(db: Db, read: (tx: Tx) => Promise<T>): Promise<T> {
  return db.tx(async (tx) => {
    await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    return read(tx)
  })
}

/** Cases with everything needed to judge them. A fixed number of queries, however many cases. */
export async function loadCases(tx: Tx, reportId: string | null): Promise<Snapshot[]> {
  const load = <T>(columns: string, table: string, order: string) =>
    tx.query<Keyed<T>>(
      `SELECT report_id AS "reportId", ${columns} FROM ${table} WHERE $1::text IS NULL OR report_id = $1 ORDER BY ${order}`,
      [reportId],
    )
  const cases = await load<CaseRecord>(
    `affected_code AS "affectedCode", desk_owner AS "deskOwner", verifier, opened_at AS "openedAt", last_lab_at AS "lastLabAt",
     decision_at AS "decisionAt", decision_known_at AS "decisionKnownAt", dispute`, 'cases', 'report_id')
  if (cases.length === 0) return []
  const reports = await load<Report>(REPORT, 'reports', 'report_id')
  const tests = await load<TestItem>(TEST, 'test_items', 'code')
  const checks = await load<LabCheck>(
    `check_id AS "checkId", question, owner, opened_at AS "openedAt", due_at AS "dueAt", ended_at AS "endedAt", outcome`,
    'lab_checks', 'opened_at, ended_at NULLS LAST')
  const outreach = await load<Outreach>(
    `outreach_id AS "outreachId", kind, opened_at AS "openedAt", promised_for AS "promisedFor",
     next_attempt_at AS "nextAttemptAt", reached_at AS "reachedAt", outcome`,
    'outreach', 'opened_at, reached_at NULLS LAST')
  const receipts = await load<Receipt>(
    `source_ref AS "sourceRef", released_at AS "releasedAt", recorded_at AS "recordedAt"`, 'release_receipts', 'report_id')

  const of = <T>(rows: Keyed<T>[], id: string) => rows.filter((r) => r.reportId === id).map(({ reportId: _, ...row }) => row as T)
  return cases.map(({ reportId: id, ...record }) => ({
    report: reports.find((r) => r.reportId === id)!,
    tests: of(tests, id),
    case: record,
    checks: of(checks, id),
    outreach: of(outreach, id),
    receipt: of(receipts, id)[0] ?? null,
  }))
}

const toRow = (s: Snapshot, now: number): QueueRow => ({
  ...summarize(s, now),
  report: s.report,
  case: s.case,
  check: openCheck(s),
  contact: openContact(s),
})

export function listOpen(db: Db): Promise<QueueView> {
  return snapshot(db, async (tx) => {
    const run = await readRun(tx)
    const rows = (await loadCases(tx, null)).map((s) => toRow(s, run.now))
    return { ...run, rows: rows.filter((r) => !r.closed).sort(byUrgency) }
  })
}

/** The most recent occurrence comes first, even when staff enter earlier events later. */
export function loadHistory(tx: Tx, reportId: string) {
  return tx.query<HistoryItem>(
    `SELECT request_id AS "requestId", edit_version AS "editVersion", actor, source, action,
       occurred_at AS "occurredAt", recorded_at AS "recordedAt", request->'data' AS data, ack->>'warning' AS warning
     FROM history WHERE report_id = $1 ORDER BY occurred_at DESC, edit_version DESC`,
    [reportId],
  )
}

export function getCase(db: Db, reportId: string, actor: Actor): Promise<CaseView> {
  return snapshot(db, async (tx) => {
    const run = await readRun(tx)
    const [found] = await loadCases(tx, reportId)
    if (!found) throw new Refusal(404, 'NOT_FOUND', 'There is no follow-up case for this report.')
    const history = await loadHistory(tx, reportId)
    const { tests, checks, outreach, receipt } = found
    return { ...run, ...toRow(found, run.now), tests, checks, outreach, receipt, history, actions: permitted(found, actor, run.now, history) }
  })
}

/** Exact references only. A near match could attach a warning to the wrong patient's order. */
export function findOrder(db: Db, orderRef: string): Promise<OrderView> {
  return snapshot(db, async (tx) => {
    const run = await readRun(tx)
    const [report] = await tx.query<Report>(`SELECT ${REPORT} FROM reports WHERE order_ref = $1`, [orderRef])
    if (!report) throw new Refusal(404, 'NOT_FOUND', 'No order has exactly this reference.')
    const tests = await tx.query<TestItem>(`SELECT ${TEST} FROM test_items WHERE report_id = $1 ORDER BY code`, [report.reportId])
    const [found] = await loadCases(tx, report.reportId)
    const caseStatus = !found ? 'NONE' : summarize(found, run.now).closed ? 'CLOSED' : 'OPEN'
    return { ...run, report, tests, caseStatus }
  })
}
