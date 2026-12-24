import { useEffect, useRef, useState, type FormEvent } from 'react'
import { flushSync } from 'react-dom'
import type { Ack, CaseView, OrderView, QueueRow, QueueView } from '../../shared/api.ts'
import { CaseSheet, type FormName } from './Case.tsx'
import { DemoPanel } from './Demo.tsx'
import { ACTOR, api, Failure, lastRequestId, sendCommand } from './client.ts'
import { CheckForm, ConflictForm, ContactForm, HandoffForm, type Block, type FormProps } from './Forms.tsx'
import { Icon } from './Icon.tsx'
import { sameTask } from './drafts.ts'
import { callNow, clock, day, describe, lateness, minutesLate, stageText, withheld } from './words.ts'

/** The queue, a new warning about an order, or one case with perhaps a form open on it. */
type View =
  | 'queue'
  | { order: OrderView; taken?: boolean }
  /** The entry keeps the case it was started from, so a later change can never slip in unseen. */
  | { opened: CaseView; entry?: { form: FormName; base: CaseView } }

/** Wide enough for the queue and a case side by side. Matches the stylesheet. */
const sideBySide = () => matchMedia('(min-width: 1001px)').matches

export function App() {
  const [queue, setQueue] = useState<QueueView | null>(null)
  const [view, setView] = useState<View>('queue')
  const [stale, setStale] = useState(false)
  const [mine, setMine] = useState(false)
  const [notice, setNotice] = useState('')
  // A failed search remains unresolved until the desk selects a case or returns explicitly.
  const [lookupText, setLookupText] = useState<string | null>(null)
  const searching = lookupText !== null
  const heading = useRef<HTMLHeadingElement>(null)
  const listHeading = useRef<HTMLHeadingElement>(null)
  const lookup = useRef<HTMLInputElement>(null)
  const dirty = useRef(false)
  /** The view as of now, for reads that finish after the screen has moved on. */
  const current = useRef<View>('queue')
  /** Only the latest read may change the screen. */
  const reads = useRef(0)
  const navigation = useRef(0)
  const pendingNavigation = useRef(false)
  const submitted = useRef('')
  const inLookup = useRef(false)
  const screen = navigation.current
  /** Real time of the last good read. After sleep the page can be far older than the refresh interval. */
  const readAt = useRef(Date.now())

  useEffect(() => {
    void refresh()
    const timer = setInterval(refresh, 15_000)
    const offline = () => {
      navigation.current++
      pendingNavigation.current = false
      reads.current++
      setStale(true)
    }
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    window.addEventListener('offline', offline)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', offline)
    }
  }, [])

  const mayLeave = () => !dirty.current || confirm('Discard what you have entered?')

  function put(next: View) {
    current.current = next
    setView(next)
  }

  /** Changes the screen and takes the keyboard to its heading, unless told where else to go. */
  function goTo(next: View, focus?: () => HTMLElement | null | undefined, shift?: QueueView) {
    reads.current++
    navigation.current++
    pendingNavigation.current = false
    submitted.current = ''
    inLookup.current = false
    dirty.current = false
    flushSync(() => {
      if (shift) setQueue(shift)
      setNotice('')
      setLookupText(null)
      put(next)
    })
    ;(focus?.() ?? heading.current ?? listHeading.current)?.focus()
  }

  /** A poll must not swallow a click, and a slow lookup must never restore an earlier order. */
  async function navigate(load: (isCurrent: () => boolean) => Promise<void>) {
    const id = ++navigation.current
    reads.current++
    pendingNavigation.current = true
    try {
      await load(() => id === navigation.current)
    } catch (error) {
      if (id === navigation.current) throw error
    } finally {
      if (id === navigation.current) pendingNavigation.current = false
    }
  }

  function open(reportId: string, intent?: { form: FormName; base: CaseView }, show = goTo) {
    return navigate(async (isCurrent) => {
      const [opened, rows] = await Promise.all([api<CaseView>(`/api/cases/${reportId}`), api<QueueView>('/api/queue')])
      if (!isCurrent()) return
      if (opened.runId !== rows.runId) throw new Error('The shift changed. Reopen the order to continue.')
      setQueue(rows)
      readAt.current = Date.now()
      setStale(false)
      if (intent && !sameTask(intent.form, intent.base, opened)) {
        show({ opened })
        setNotice(`${opened.report.orderRef} changed. The earlier action is no longer available. Check the latest details.`)
        return
      }
      show({ opened, ...(intent && { entry: { form: intent.form, base: opened } }) })
    })
  }

  /** Brings the page up to date without moving the keyboard or touching anything typed. */
  async function refresh() {
    if (pendingNavigation.current) return
    const read = ++reads.current
    const at = current.current
    if (Date.now() - readAt.current > 30_000) setStale(true)
    try {
      const rows = await api<QueueView>('/api/queue')
      let next: View = at
      let landed: CaseView | null = null
      let reset = false
      if (at !== 'queue') {
        const { runId, report } = 'order' in at ? at.order : (at.entry?.base ?? at.opened)
        reset = runId !== rows.runId
        if (!reset) {
          const order = 'order' in at ? await api<OrderView>(`/api/orders/${encodeURIComponent(report.orderRef)}`) : null
          const latest = order?.caseStatus === 'NONE' ? null : await api<CaseView>(`/api/cases/${report.reportId}`)
          if (latest && latest.runId !== runId) throw new Error('The shift changed while reading.')
          // A save whose answer was lost shows up in the history under its own request ID.
          const entering = 'order' in at || at.entry
          if (entering && !inLookup.current && latest?.history.some((h) => h.editVersion > report.editVersion && h.requestId === submitted.current)) landed = latest
          else if (latest) next = 'order' in at ? { ...at, taken: true } : { ...at, opened: latest }
        }
      }
      if (read !== reads.current) return
      if (reset) {
        navigation.current++
        submitted.current = ''
      }
      setQueue(rows)
      readAt.current = Date.now()
      setStale(false)
      if (landed) {
        goTo({ opened: landed })
        setNotice('Your save went through. The answer was only delayed.')
      } else if (reset && at !== 'queue' && 'opened' in at && !at.entry) {
        goTo('queue', undefined, rows)
        setNotice('The demo was reset, so the case you had open is gone.')
      } else {
        put(next)
      }
    } catch {
      if (read === reads.current) setStale(true)
    }
  }
  function restart() {
    // Replace both together. Otherwise the desktop can reopen the old top case during reset.
    return navigate(async (isCurrent) => {
      const rows = await api<QueueView>('/api/queue')
      if (!isCurrent()) return
      readAt.current = Date.now()
      setStale(false)
      setMine(false)
      goTo('queue', undefined, rows)
    })
  }
  /** Shows what the demo just recorded, without taking the keyboard away from the demo. */
  function showStory() {
    if (screen !== navigation.current) return refresh()
    return open('R-042', undefined, (next) => {
      submitted.current = ''
      inLookup.current = false
      dirty.current = false
      setNotice('')
      setLookupText(null)
      put(next)
    })
  }
  function recheck() {
    setStale(true)
    void refresh()
  }

  function showError(error: Error) {
    setNotice(error.message)
    recheck()
  }

  function changeLookup(text: string | null) {
    navigation.current++
    pendingNavigation.current = false
    inLookup.current = text !== null
    setLookupText(text)
    setNotice('')
  }

  function returnFromLookup() {
    changeLookup(null)
    // Do not reveal a previous script until the same case has been checked again.
    if (view !== 'queue') setStale(true)
    void refresh()
    lookup.current?.focus()
  }

  async function find(event: FormEvent) {
    event.preventDefault()
    if (!mayLeave()) return
    const orderRef = lookup.current!.value.trim().toUpperCase()
    if (!orderRef) return setNotice('Enter the reference from the order slip.')
    try {
      await navigate(async (isCurrent) => {
        const order = await api<OrderView>(`/api/orders/${encodeURIComponent(orderRef)}`)
        if (!isCurrent()) return
        if (order.caseStatus === 'NONE') goTo({ order })
        else await open(order.report.reportId)
      })
    } catch (error) {
      if (!(error instanceof Failure && error.status === 404)) return showError(error as Error)
      setNotice(`No order is exactly “${orderRef}”. Read the reference again from the order slip, or ask the lab to confirm it.`)
    }
  }

  async function save(response: Promise<Ack>) {
    const origin = navigation.current
    submitted.current = lastRequestId()
    const { reportId, runId } = await response
    // Late replies may refresh the queue, but cannot replace another draft or lookup.
    if (origin !== navigation.current || runId !== queue?.runId) return refresh()
    dirty.current = false
    try {
      await open(reportId)
    } catch {
      goTo('queue')
      setStale(true)
      setNotice('That was saved, but this page could not be brought up to date.')
    }
  }

  async function takeOver({ runId, now, report, case: { deskOwner } }: CaseView) {
    try {
      await save(sendCommand({ runId, report }, 'AcceptHandover', Math.max(now, queue!.now), { fromOwner: deskOwner }))
    } catch (error) {
      showError(error as Error)
    }
  }

  /** One step back: from a form to its case, from anything else to the queue. Beside the queue, a case stays open. */
  function back() {
    if (searching) return returnFromLookup()
    if (view === 'queue' || !mayLeave()) return
    if ('order' in view) return goTo('queue', () => lookup.current)
    const { opened, entry } = view
    const { reportId } = opened.report
    if (entry && expired) return goTo('queue')
    if (entry) return void open(reportId).catch(() => {
      setStale(true)
      goTo({ opened })
    })
    if (sideBySide()) return document.getElementById(reportId)?.focus()
    goTo('queue', () => document.getElementById(reportId))
  }

  const fresh = <T extends QueueRow>(row: T) => (stale ? withheld(row) : row)
  const rows = queue?.rows.map(fresh) ?? []
  const own = rows.filter((r) => r.case.deskOwner === ACTOR)
  const listed = mine ? own : rows
  const caseView = view !== 'queue' && 'opened' in view ? view : null
  const entry = caseView?.entry
  const expired = queue !== null && view !== 'queue' && ('order' in view ? view.order : (entry?.base ?? view.opened)).runId !== queue.runId
  const opened = caseView && (expired ? withheld(caseView.opened) : fresh(caseView.opened))
  // The queue may be read again while a form keeps its older case.
  const now = queue && (expired ? queue.now : Math.max(queue.now, opened?.now ?? 0))
  const top = (listed[0] ?? rows[0])?.report.reportId

  // Beside the queue there is always a case on show. It opens quietly, so the keyboard stays where it was.
  useEffect(() => {
    if (!searching && view === 'queue' && top && sideBySide()) open(top, undefined, put).catch(() => setStale(true))
  }, [view, top, searching])

  function block(): Block | null {
    if (expired) return { text: <p>The demo was reset, so this can no longer be saved. Note down what you need, then cancel.</p> }
    if (view !== 'queue' && 'order' in view) {
      const { orderRef } = view.order.report
      return view.taken ? { text: <p>Someone else has just recorded a follow-up for {orderRef}, so this one cannot be added. Cancel, then find {orderRef} to see theirs.</p> } : null
    }
    if (!opened || !entry) return null
    const { base, form } = entry
    const news = opened.history.filter((h) => h.editVersion > base.report.editVersion)
    const { orderRef } = opened.report
    const { deskOwner } = opened.case
    const allowed = sameTask(form, base, opened)
    if (allowed && opened.report.editVersion === base.report.editVersion) return null
    return {
      text: (
        <>
          <p>
            {orderRef} changed while this was open. This entry is not saved yet, and nothing you typed is lost.{' '}
            {!allowed && (deskOwner === ACTOR
              ? 'This entry no longer applies, so cancel to see what is open.'
              : `${deskOwner} owns this case now. To record this yourself, cancel, take the case over and enter it again.`)}
          </p>
          <ul>{news.map((h) => <li key={h.requestId}>{clock(h.occurredAt)} {describe(h, opened.outreach)}</li>)}</ul>
        </>
      ),
      ...(allowed && !stale && { onContinue: () => put({ opened: caseView!.opened, entry: { form, base: caseView!.opened } }) }),
    }
  }
  const form: FormProps = {
    heading, onDirty: () => (dirty.current = true), onSave: save, onCancel: back, onFailed: recheck, locked: stale, block: block(),
  }
  const selected = view === 'queue' ? null : ('order' in view ? view.order : view.opened).report
  const urgent = rows.filter((r) => ['DISPUTED', 'OVERDUE', 'DUE'].includes(r.urgency))

  return (
    <div className={`page ${view === 'queue' || searching ? 'on-queue' : 'on-sheet'}`} data-open={searching ? undefined : selected?.reportId} onKeyDown={(e) => e.key === 'Escape' && back()}>
      {queue && <DemoPanel
        queue={queue} mayLeave={mayLeave} onChanged={refresh} onRecorded={showStory} onReset={restart}
        activeReportId={selected?.reportId} stale={stale} lookupBlocked={searching}
        onReturn={() => mayLeave() && open('R-042').catch(showError)}
      />}
      <div className="window">
      <header>
        <h1><span className="mark" /> By Two</h1>
        <p>Front desk <b>{ACTOR}</b></p>
        {now && <p className="date"><span>{day(now)}</span> <time>{clock(now).slice(-5)}</time></p>}
      </header>
      <div className="alerts" role="alert">
        {stale && (
          <div className="problem">
            <p>
              {queue ? `This page may be out of date. It shows what was known at ${clock(now!)}. Saving is locked until the server answers.` : 'The server does not answer.'}{' '}
              Trying again every 15 seconds.
            </p>
            <button type="button" className="quiet" onClick={refresh}>Try now</button>
          </div>
        )}
        {notice && <p className="problem">{notice}</p>}
      </div>
      <p className="unseen" role="status">
        {urgent.map((r) => `${r.report.orderRef} ${{ DISPUTED: 'in dispute', OVERDUE: 'overdue', DUE: 'due now' }[r.urgency as 'DUE']}`).join(', ')}
      </p>

      <div className="sheet">
        <nav aria-label="Follow-ups">
          <form className="lookup" role="search" onSubmit={find}>
            <label htmlFor="order">Find order by reference</label>
            <input id="order" ref={lookup} required placeholder="Order ID" autoComplete="off" spellCheck={false} size={6} maxLength={40} value={lookupText ?? ''} onChange={(e) => changeLookup(e.target.value)} />
            <button><Icon name="next" /><span className="unseen">Find order</span></button>
          </form>
          {searching && (
            <button type="button" className="quiet resume" onClick={returnFromLookup}>
              {selected ? `Return to ${selected.orderRef}` : 'Cancel lookup'}
            </button>
          )}
          <div className="list-head">
            <h2 ref={listHeading} tabIndex={-1}>Follow-ups</h2>
            <div className="choices" role="group" aria-label="Show">
              <button type="button" aria-pressed={!mine} onClick={() => setMine(false)}>All {rows.length}</button>
              <button type="button" aria-pressed={mine} onClick={() => setMine(true)}>Mine {own.length}</button>
            </div>
          </div>
          {queue && rows.length === 0 && <p className="empty">No recorded follow-ups. This does not mean every report is on time.</p>}
          {rows.length > 0 && listed.length === 0 && <p className="empty">None of the open follow-ups are yours.</p>}
          <ul>
            {listed.map((row) => (
              <li key={row.report.reportId}>
                <Row row={row} now={now!} selected={!searching && row.report.reportId === opened?.report.reportId} onPick={() => mayLeave() && open(row.report.reportId).catch(showError)} />
              </li>
            ))}
          </ul>
        </nav>

      {searching && <p className="lookup-help" role="status">Confirm the order reference or select a follow-up to see its details.</p>}
      <main hidden={searching}>
        {view !== 'queue' && 'order' in view ? (
          <HandoffForm key={view.order.report.reportId} order={view.order} {...form} />
        ) : opened ? (
          <CaseSheet
            view={opened} now={now!} stale={stale || expired} heading={heading} onBack={back} onTakeOver={() => takeOver(opened)}
            onForm={(form) => open(opened.report.reportId, { form, base: opened }).catch(showError)}
          >
            {entry && (entry.form === 'check' ? (
              <CheckForm current={opened} view={entry.base} {...form} />
            ) : entry.form === 'contact' ? (
              <ContactForm current={opened} view={entry.base} {...form} />
            ) : (
              <ConflictForm view={entry.base} {...form} />
            ))}
          </CaseSheet>
        ) : (
          !stale && <p className="empty" role="status">{queue ? 'Find an order to record a warning from the lab.' : 'Loading the queue…'}</p>
        )}
      </main>
      </div>
      </div>
    </div>
  )
}

/** One case at a glance: how late, what is known, and both commitments with their owners. */
function Row({ row, now, selected, onPick }: { row: QueueRow; now: number; selected: boolean; onPick: () => void }) {
  const { report, case: record, check, contact, next } = row
  const immediate = callNow(row, now)
  const promise = contact?.promisedFor
  const twoLate = row.checkOverdue && row.contactOverdue
  const late = record.dispute ? 'in dispute' : immediate ? 'Call now' : twoLate ? 'Both overdue' : next && lateness(next.dueAt, now)
  const differentAttempt = promise != null && contact && promise !== contact.nextAttemptAt
  return (
    <button type="button" id={report.reportId} className="row" aria-current={selected || undefined} onClick={onPick}>
      <span><b>{report.orderRef}</b>{late && <span className={late === 'due now' || immediate ? 'soon' : 'late'}>{late}</span>}</span>
      <span>{stageText(row)}{record.decisionAt && <small>Leaves {clock(record.decisionAt)}</small>}</span>
      <span className="pair">
        <span><Icon name="flask" /><span className="unseen">Lab check </span>{check ? <>{check.owner} <b>{clock(check.dueAt)}</b></> : 'none open'}</span>
        <span><Icon name="phone" /><span className="unseen">Patient call </span>{contact ? <>{record.deskOwner} <b>{clock(contact.promisedFor ?? contact.nextAttemptAt)}</b></> : 'none open'}</span>
      </span>
      {twoLate && check && contact && (
        <span className="pair late-pair">
          <span>Lab {minutesLate(check.dueAt, now)} late</span>
          <span>Call {minutesLate(Math.min(contact.nextAttemptAt, promise ?? Infinity), now)} late</span>
        </span>
      )}
      {differentAttempt && !immediate && <small>Next try {clock(contact.nextAttemptAt)}</small>}
      {selected && <span className="row-facts"><small>Est. {clock(report.estimateAt)}</small><small>Lab update {clock(record.lastLabAt)}</small></span>}
    </button>
  )
}
