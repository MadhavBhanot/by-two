import type { CaseView } from '../../shared/api.ts'

const COMMAND = { check: 'RecordCheck', contact: 'RecordContact', conflict: 'FlagConflict' } as const

/** Re-reading the case must never turn a click or draft into work on the next obligation. */
export function sameTask(form: keyof typeof COMMAND, initial: CaseView, latest: CaseView) {
  if (initial.runId !== latest.runId || initial.report.reportId !== latest.report.reportId ||
      !latest.actions.includes(COMMAND[form])) return false

  if (form === 'check') return !!initial.check && latest.check?.checkId === initial.check.checkId
  if (form === 'contact') return !!initial.contact && latest.contact?.outreachId === initial.contact.outreachId
  return true
}
