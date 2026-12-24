import { useEffect, useRef, useState } from 'react'
import type { CaseView, OrderView, QueueView } from '../../shared/api.ts'
import { ACTOR, api, Failure, sendCommand } from './client.ts'
import { Icon } from './Icon.tsx'
import { Person, type Speaker } from './Person.tsx'
import { entryFor, momentAt, STORIES, storyProgress, type StoryName } from './story.ts'
import { clock, parseTime } from './words.ts'

const RECORDS = [
  ['R-043-release', 'Another patient’s record'],
  ['R-042-release', 'The right record'],
  ['R-042-incomplete', 'An incomplete record'],
] as const
const NAMES: Record<Speaker, string> = { lab: 'V1, in the lab', desk: 'D2, at the front desk', patient: 'The patient' }

interface Props {
  queue: QueueView
  activeReportId?: string
  stale: boolean
  lookupBlocked?: boolean
  onReturn: () => void
  /** Asks before anything typed is thrown away. */
  mayLeave: () => boolean
  onChanged: () => Promise<void>
  onRecorded: () => Promise<void>
  onReset: () => Promise<void>
}

// One synthetic shift is shared by every tab. Retain only the branch name and run ID.
const BRANCH = 'by-two-story'
function readStory(runId: string): StoryName {
  const saved = localStorage.getItem(BRANCH)
  if (saved === runId + '/missed') return 'missed'
  if (saved === runId + '/main') return 'main'
  return new URLSearchParams(location.search).get('story') === 'missed' ? 'missed' : 'main'
}

/** Plays the clock, the lab's release system and everyone outside the desk. Nothing here belongs to the product. */
export function DemoPanel({ queue, activeReportId, stale, lookupBlocked, onReturn, mayLeave, onChanged, onRecorded, onReset }: Props) {
  const { runId, now } = queue
  const [story, setStory] = useState(() => readStory(runId))
  const [result, setResult] = useState<{ key: string; text: string }>()
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(true)
  const [record, setRecord] = useState<OrderView | CaseView | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const intro = useRef<HTMLDialogElement>(null)
  const { current, next } = momentAt(story, now)
  const moments = STORIES[story]
  const step = moments.indexOf(current)
  const version = queue.rows.find(row => row.report.reportId === 'R-042')?.report.editVersion
  const target = record && record.runId === runId && record.now === now &&
    ('case' in record && !record.closed ? record.report.editVersion : undefined) === version ? record : null
  const key = [runId, story, now, version].join('/')
  const blocked = stale || unavailable || lookupBlocked
  const progress = target && !stale && !unavailable ? storyProgress(story, target) : null
  const done = !!progress && progress.count > step && !progress.issue
  const actor = current.desk ?? 'D1'
  const elsewhere = actor !== ACTOR
  const offCase = !!target && 'case' in target && activeReportId !== 'R-042'
  const issue = progress?.issue
  const retryAt = progress?.retryAt
  const title = blocked || issue ? 'Demo paused' : !progress ? 'Checking L-042…' : offCase ? 'Return to L-042'
    : done && current.outcome === 'REACHED_RELEASE' ? 'Patient told' : current.title

  function choose(chosen: StoryName) {
    localStorage.setItem(BRANCH, runId + '/' + chosen)
    setStory(chosen)
    setResult(undefined)
  }

  useEffect(() => {
    const sync = () => setStory(readStory(runId))
    sync()
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [runId])

  useEffect(() => {
    let live = true
    async function read() {
      // A closed case has left the queue, so distinguish it from a fresh order.
      const order = version === undefined ? await api<OrderView>('/api/orders/L-042') : null
      const latest = order?.caseStatus === 'NONE' ? order : await api<CaseView>('/api/cases/R-042')
      if (live) {
        setRecord(latest)
        setUnavailable(false)
      }
    }
    if (!stale) read().catch(() => { if (live) setUnavailable(true) })
    return () => void (live = false)
  }, [queue, stale, version])

  // A reset from another tab must never cover an unsaved entry with the intro.
  const initialRun = useRef(runId)
  const fresh = runId === initialRun.current && !blocked && !!progress && !issue && progress.count === 0 && step === 0
  useEffect(() => {
    if (fresh && !sessionStorage.introduced) intro.current?.showModal()
  }, [fresh])

  const guide = !open || blocked || !progress || done || issue || elsewhere ? '' : current.does
  useEffect(() => void (document.documentElement.dataset.guide = guide), [guide])

  /** A lost reply can mean the action committed. Read the record again before telling the story. */
  async function run(act: () => Promise<unknown>, then = onChanged) {
    if (busy || stale || lookupBlocked) return
    setBusy(true)
    setResult(undefined)
    try {
      await act()
      await then()
    } catch (error) {
      setResult({ key, text: error instanceof Failure && error.status < 500
        ? `Refused. ${error.message}`
        : 'Couldn’t confirm that step. Check the latest record before trying again.' })
      await onChanged().catch(() => {})
    } finally {
      setBusy(false)
    }
  }

  const move = (time: string) => run(() => api('/demo/advance', { runId, to: parseTime(time, now) }))

  function send(fixtureId: string) {
    if (!target || !('case' in target)) return
    const { report } = target
    void run(() => api('/demo/evidence', {
      runId, requestId: crypto.randomUUID(), expectedVersion: report.editVersion, reportId: report.reportId, fixtureId,
    }))
  }

  function doIt() {
    if (!target || !mayLeave()) return
    // Submit precisely the version shown. A concurrent change must trigger a review, never retarget a call.
    void run(() => sendCommand(target, ...entryFor(current, target, now)), onRecorded)
  }

  function reset() {
    if (!confirm('Start again at 13:10? This clears everything recorded in this demo, in every tab.')) return
    void run(async () => {
      const nextRun = await api<{ runId: string }>('/demo/reset', {})
      localStorage.setItem(BRANCH, nextRun.runId + '/' + story)
    }, onReset)
  }

  function begin(chosen: StoryName) {
    sessionStorage.introduced = 'yes'
    choose(chosen)
    intro.current?.close()
  }

  const scene = (
    <div className="scene">
      {lookupBlocked ? (
        <p>Finish the order lookup or return to the case to resume the guide.</p>
      ) : stale || unavailable ? (
        <p role="status">Waiting for a fresh record of L-042.</p>
      ) : !progress ? (
        <p role="status">Checking L-042…</p>
      ) : (
        <>
          {offCase && <button type="button" className="ready" disabled={busy} onClick={onReturn}>Open L-042</button>}
          {issue ? (
            <>
              <p role="status">{issue}</p>
              {retryAt && !offCase && (
                <button type="button" className="ready" disabled={busy}
                  onClick={() => run(() => api('/demo/advance', { runId, to: retryAt }))}>
                  Go to retry · {clock(retryAt)}
                </button>
              )}
              <button type="button" className="ready" onClick={() => setOpen(false)}>Continue without guide</button>
            </>
          ) : done ? (
            <>
              {(!offCase || !next) && <p>{current.after}</p>}
              {next
                ? !offCase && <button type="button" className="ready" disabled={busy} onClick={() => move(next.time)}>Next: {next.time} <Icon name="next" /></button>
                : <button type="button" className="ready" disabled={busy} onClick={reset}>Play it again</button>}
            </>
          ) : !offCase && (
            <>
              <div className="says" key={current.time}>
                <Person who={current.who} />
                <div>
                  <small>{NAMES[current.who]}</small>
                  <p>{current.says}</p>
                </div>
              </div>
              {elsewhere ? (
                <a className="ready" href={`/?desk=${actor}&story=${story}`} target="_blank" rel="noreferrer">Open the desk as {actor}</a>
              ) : (
                <>
                  <p><b>Your move:</b> {current.task}</p>
                  {current.does === 'ReceiveEvidence' ? (
                    <p className="records">
                      {RECORDS.map(([id, label]) => (
                        <button key={id} type="button" disabled={busy} onClick={() => send(id)}>{label}</button>
                      ))}
                      <small>Incomplete pauses the case until you start over.</small>
                    </p>
                  ) : (
                    <button type="button" className="ready" disabled={busy} onClick={doIt}><Icon name="play" /> Do it for me</button>
                  )}
                </>
              )}
            </>
          )}
          {result?.key === key && <p role="status">{result.text}</p>}
        </>
      )}
    </div>
  )

  return (
    <section className={open ? 'demo' : 'demo shut'} aria-label="Demo">
      <div className="demo-head">
        <p><b>Demo story · L-042</b> Made-up people and data. Not part of the product.</p>
        <button type="button" className="fold" aria-expanded={open} title={open ? 'Hide the story' : 'Show the story'} onClick={() => setOpen(!open)}><Icon name="side" /><span className="unseen">Demo story</span></button>
      </div>
      <div className="choices" role="group" aria-label="Story">
        <button type="button" aria-pressed={story === 'main'} disabled={busy} onClick={() => choose('main')}>Normal day</button>
        <button type="button" aria-pressed={story === 'missed'} disabled={busy} onClick={() => choose('missed')}>Lab goes quiet</button>
      </div>

      <ol className="journey" aria-label="The story, step by step">
        {moments.map((m, i) => {
          const here = i === step
          const past = i < (progress?.count ?? 0) && !(here && issue)
          return (
            <li key={m.time} className={`${past ? 'past' : ''} ${here ? 'here' : ''}`} aria-current={here ? 'step' : undefined} title={open ? undefined : `${m.time} ${m.label}`}>
              <i>{past && <><Icon name="check" /><span className="unseen">Done: </span></>}</i>
              <b>{here ? title : m.label}</b>
              <time>{m.time}</time>
              {here && open && scene}
            </li>
          )
        })}
      </ol>

      <div className="demo-foot">
        <button type="button" onClick={() => intro.current?.showModal()}>What is this?</button>
        <button type="button" disabled={busy || stale || lookupBlocked} onClick={reset}>Start over</button>
      </div>

      <dialog ref={intro} className="intro" aria-labelledby="intro-title" onKeyDown={(e) => e.stopPropagation()} onClose={() => (sessionStorage.introduced = 'yes')}>
        <p className="brand"><span className="mark" /> By Two</p>
        <h2 id="intro-title">They expect the report by two. It may be late.</h2>
        <p>Someone in the lab knows. The patient doesn’t. In a small lab, that news often gets lost at the front desk.</p>
        <ul>
          <li><q>One test has to be run again.</q><Person who="lab" /><b>The lab</b> knows first</li>
          <li><q>Who checks back? Who calls them?</q><Person who="desk" /><b>You</b> run the front desk</li>
          <li><q>I have to leave at three.</q><Person who="patient" /><b>The patient</b> is waiting</li>
        </ul>
        <p><b>By Two tracks two tasks.</b> The lab checks back. You call the patient. Nobody can say “ready” until the lab proves it.</p>
        <div className="begin">
          <button type="button" className="action" onClick={() => begin('main')}>Start the story</button>
          <button type="button" className="quiet" onClick={() => begin('missed')}>What if the lab goes quiet?</button>
        </div>
        <small>Everyone here is made up. Press “Do it for me” to watch, or follow the glowing tag and do it yourself.</small>
      </dialog>
    </section>
  )
}
