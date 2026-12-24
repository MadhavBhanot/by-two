import { useState, type FormEvent, type ReactNode, type Ref } from 'react'
import type { Ack, CaseView, CommandOf, ConflictReason, OrderView, Report } from '../../shared/api.ts'
import { TEST_NAMES, type TestCode } from '../../shared/tests.ts'
import { Words } from './Case.tsx'
import { Failure, sendCommand, type CommandArgs } from './client.ts'
import { clock, CONFLICT, parseTime, QUESTION, TEST_STATE, TIME_PATTERN } from './words.ts'

export interface Block {
  text: ReactNode
  /** Missing when the entry can no longer be saved at all. */
  onContinue?: () => void
}
export interface FormProps {
  heading: Ref<HTMLHeadingElement>
  onDirty: () => void
  onSave: (response: Promise<Ack>) => Promise<void>
  onCancel: () => void
  /** Called after any failed save, so the page can find out what happened. */
  onFailed: () => void
  /** The page may be out of date, so nothing can be saved yet. */
  locked: boolean
  /** Something changed underneath this entry. */
  block: Block | null
}
type Fact = CommandOf<'RecordHandoff'>['data']['facts'][number]
/** What to send, or a sentence about what is still missing. */
type Built = CommandArgs | string

interface FrameProps extends FormProps {
  target: { runId: string; report: Report }
  title: ReactNode
  facts: ReactNode
  save: string
  build: (form: FormData) => Built
  chase?: CommandArgs
  children: ReactNode
}

function Frame({ target, title, facts, save, build, chase, heading, onDirty, onSave, onCancel, onFailed, locked, block, children }: FrameProps) {
  const [problem, setProblem] = useState('')
  const [saving, setSaving] = useState(false)

  const [changed, setChanged] = useState(false)
  const disabled = saving || locked || block !== null

  async function record(built: Built) {
    if (disabled) return
    if (typeof built === 'string') return setProblem(built)
    setProblem('')
    setSaving(true)
    try {
      await onSave(sendCommand(target, ...built))
    } catch (error) {
      const { message } = error as Error
      // Without a clear refusal the save may have gone through, so do not say it failed.
      setProblem(error instanceof Failure && error.status < 500 ? `Not saved. ${message}` : `${message} Saving again cannot record it twice.`)
      onFailed()
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="entry"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        void record(build(new FormData(event.currentTarget)))
      }}
      onChange={() => { setChanged(true); onDirty() }}
    >
      <h2 className="title" ref={heading} tabIndex={-1}>{title}</h2>
      <p className="facts">{facts}</p>
      {chase && (
        <p className="facts">
          <button type="button" className="quiet" data-does="RecordChase" disabled={disabled}
            onClick={() => {
              if (!changed || confirm('Discard this draft answer and record that V1 did not reply?')) void record(chase)
            }}
          >Tried V1 · no reply</button>
        </p>
      )}
      <div style={{ display: 'contents' }} inert={saving}>{children}</div>
      <div role="alert">
        {block && (
          <div className="problem">
            {block.text}
            {block.onContinue && (
              <button
                type="button" className="quiet"
                onClick={() => {
                  setProblem('')
                  block.onContinue!()
                }}
              >
                Keep my entries and continue
              </button>
            )}
          </div>
        )}
      </div>
      <div className="finish">
        <button type="button" className="quiet" onClick={onCancel}>Cancel</button>
        <button className="action" disabled={disabled}>{saving ? 'Saving…' : save}</button>
      </div>
      <p className="problem" role="alert">{block ? '' : problem}</p>
    </form>
  )
}

export function HandoffForm({ order, ...props }: FormProps & { order: OrderView }) {
  const { now, report, tests } = order

  function build(form: FormData): Built {
    const facts = readFacts(form, tests)
    const repeats = facts.filter((f) => f.state === 'REPEAT')
    if (repeats.length === 0) return 'Mark the test that needs a repeat. A follow-up starts with one.'
    if (repeats.length > 1) return 'A follow-up can hold one repeat. Ask V1 how the lab wants to handle the others.'
    return ['RecordHandoff', time(form, 'saidAt', now)!, {
      orderRef: report.orderRef,
      sampleRef: report.sampleRef,
      edition: report.edition,
      verifier: 'V1',
      affectedCode: repeats[0]!.code,
      facts,
      nextCheckAt: time(form, 'nextCheckAt', now)!,
    }]
  }

  return (
    <Frame
      {...props} target={order} build={build} save="Save handoff"
      title={<>What did V1 say about <em>{report.orderRef}?</em></>}
      facts={<>
        <span>Sample <strong>{report.sampleRef}</strong></span>
        <span>Report <strong>{report.reportId}</strong>, edition <strong>{report.edition}</strong></span>
        <span>Estimate {clock(report.estimateAt)}</span>
        <span>No follow-up recorded. Check these references with V1 first.</span>
      </>}
    >
      <div className="tests">
        {tests.map(({ code }) => (
          <Choice key={code} name={code} legend={testName(code)} options={[['', 'Not mentioned'], ...said('VERIFIED', 'BATCH_WAIT', 'REPEAT')]} />
        ))}
      </div>
      <Times now={now} />
    </Frame>
  )
}

export function CheckForm({ view, current, ...props }: FormProps & { view: CaseView; current: CaseView }) {
  const { now, report, check, tests } = view
  if (!check) return <button type="button" className="quiet" onClick={props.onCancel}>Check closed. Return to the case</button>
  const canChase = current.actions.includes('RecordChase') && current.check?.checkId === check.checkId
  const open = tests.filter((t) => t.state !== 'VERIFIED')
  const review = report.review === 'REQUIRED' ? (['SENT', 'Sent for review'] as const) : report.review === 'SENT' ? (['ACCEPTED', 'Accepted by the doctor'] as const) : null

  const build = (form: FormData): Built => [
    'RecordCheck',
    time(form, 'saidAt', now)!,
    {
      checkId: check.checkId,
      verifier: 'V1',
      facts: readFacts(form, open),
      ...(review && form.get('review') && { review: review[0] }),
      nextCheckAt: time(form, 'nextCheckAt', now)!,
    },
  ]

  return (
    <Frame
      {...props} target={view} build={build} save="Save answer"
      chase={canChase ? ['RecordChase', current.now, { checkId: check.checkId }] : undefined}
      title={<>What did V1 answer about <em>{report.orderRef}?</em></>}
      facts={<>
        <strong>{QUESTION[check.question]}</strong>
        <span>Save an answer only if V1 replied. If V1 said “still waiting”, leave the tests unmarked.</span>
        {canChase && <span>Recording no reply keeps the original deadline.</span>}
        {check.question === 'RELEASE' && <span>Hearing that it was released is not enough. The lab’s own release record confirms it.</span>}
      </>}
    >
      <div className="tests">
        {open.map(({ code, state }) => (
          <Choice
            key={code} name={code} legend={testName(code)}
            options={[['', 'Not mentioned'], state === 'REPEAT' ? ['REPEAT', 'Still needs a repeat'] : ['BATCH_WAIT', 'Waiting for batch'], ['VERIFIED', 'Verified']]}
          />
        ))}
        {review && <Choice name="review" legend="Review" options={[['', 'Not mentioned'], [...review]]} />}
      </div>
      <Times now={now} />
    </Frame>
  )
}

export function ContactForm({ view, current, ...props }: FormProps & { view: CaseView; current: CaseView }) {
  const { now, report, contact } = view
  const [outcome, setOutcome] = useState('')
  const [plan, setPlan] = useState<{ next?: number; leaves?: number }>({})
  if (!contact) return <button type="button" className="quiet" onClick={props.onCancel}>Call closed. Return to the case</button>
  const { outreachId } = contact
  const withheld = props.locked || props.block !== null || current.contact?.outreachId !== outreachId
  const canSayReleased = current.canSayReleased && !withheld
  const leaves = plan.leaves ?? current.case.decisionAt
  const missed = outcome === 'NO_ANSWER' || outcome === 'UNVERIFIED'
  const options: [string, string][] = [
    ...(canSayReleased ? [['REACHED_RELEASE', 'Told them it is available'] as [string, string]] : []),
    ...(contact.kind === 'FINAL' ? [] : [['REACHED_UPDATE', 'Gave them an update'] as [string, string]]),
    ['NO_ANSWER', 'No answer'],
    ['UNVERIFIED', 'Could not confirm who answered'],
  ]

  function build(form: FormData): Built {
    if (withheld || form.get('outcome') !== outcome) return 'Check the latest call details and choose an outcome.'
    const calledAt = time(form, 'calledAt', now)!
    const retry = (outcome === 'REACHED_UPDATE' || outcome === 'REACHED_RELEASE') && current.history.some((h) =>
      h.action === 'RecordContact' && 'outreachId' in h.data && h.data.outreachId === outreachId &&
      Math.floor(h.occurredAt / 60) === Math.floor(calledAt / 60))
    if (retry && !confirm(`An unsuccessful attempt is recorded at ${clock(calledAt)}. Did you reach the patient on a separate call in the same minute?`)) {
      return 'Check the call time and outcome before saving.'
    }
    const confirmed = retry ? { confirmedRetry: true as const } : {}
    switch (outcome) {
      case 'NO_ANSWER':
      case 'UNVERIFIED':
        return ['RecordContact', calledAt, { outreachId, outcome, nextAttemptAt: time(form, 'nextAttemptAt', now)! }]
      case 'REACHED_UPDATE':
        return ['RecordContact', calledAt, { outreachId, outcome, ...confirmed, nextPromiseAt: time(form, 'nextPromiseAt', now), decisionAt: time(form, 'decisionAt', now) }]
      case 'REACHED_RELEASE':
        if (!canSayReleased) return 'Check the latest release evidence first.'
        return ['RecordContact', calledAt, { outreachId, outcome, ...confirmed }]
      default:
        return 'Choose how the call went.'
    }
  }

  /** Draft values stay fixed while the confirmed departure can change on refresh. */
  function checkPlan(form: FormData) {
    setPlan({
      next: time(form, missed ? 'nextAttemptAt' : 'nextPromiseAt', now),
      leaves: time(form, 'decisionAt', now),
    })
  }

  return (
    <Frame
      {...props} target={view} build={build} save="Save call"
      title={<>How did the call about <em>{report.orderRef}</em> go?</>}
      facts={<span>Record a call only after it happened. Confirm who you are speaking to before you say anything about the report.</span>}
    >
      <Words of={current} withheld={withheld} />
      <div className="tests">
        <Choice name="outcome" legend="The call" options={options} selected={outcome} onSelect={(value) => {
          const retry = value === 'NO_ANSWER' || value === 'UNVERIFIED'
          if (retry !== missed) setPlan({})
          setOutcome(value)
        }} />
      </div>
      <div className="times" onChange={(e) => checkPlan(new FormData((e.target as HTMLInputElement).form!))}>
        <TimeField name="calledAt" label="Called at" value={clock(now)} />
        {missed && <TimeField name="nextAttemptAt" label="Try again at" ahead />}
        {outcome === 'REACHED_UPDATE' && <>
          <TimeField name="nextPromiseAt" label="Promised another call by (if agreed)" optional ahead />
          <TimeField name="decisionAt" label="Patient leaves at (if they said)" optional ahead />
        </>}
      </div>
      {plan.next !== undefined && leaves !== null && plan.next > leaves && (
        <p className="warning" role="status">That {missed ? 'retry' : 'call'} would come after the patient leaves at {clock(leaves)}. {missed ? 'Try earlier' : 'Offer an earlier time'} if you can. You can still save it.</p>
      )}
      {missed && contact.promisedFor && <p className="facts">Original promise · call by {clock(contact.promisedFor)}.</p>}
    </Frame>
  )
}

export function ConflictForm({ view, ...props }: FormProps & { view: CaseView }) {
  const build = (form: FormData): Built => {
    const reason = form.get('reason') as ConflictReason | null
    return reason ? ['FlagConflict', view.now, { reason }] : 'Choose what does not match.'
  }
  return (
    <Frame
      {...props} target={view} build={build} save="Flag conflict"
      title={<>What does not match on <em>{view.report.orderRef}?</em></>}
      facts={<span>This pauses everything the desk can say about the report until the lab settles it. Only the lab can lift the pause. Both deadlines stay.</span>}
    >
      <div className="tests">
        <Choice name="reason" legend="In conflict" options={Object.entries(CONFLICT)} none />
      </div>
    </Frame>
  )
}

export const testName = (code: string) => TEST_NAMES[code as TestCode] ?? code

const said = (...states: Fact['state'][]) => states.map((s): [string, string] => [s, TEST_STATE[s]])

const readFacts = (form: FormData, tests: { code: string }[]) =>
  tests.flatMap(({ code }) => {
    const state = form.get(code) as Fact['state'] | ''
    return state ? [{ code, state }] : []
  })

/** Undefined when an optional time was left empty. */
function time(form: FormData, name: string, now: number) {
  const typed = (form.get(name) as string | null)?.trim()
  return typed ? parseTime(typed, now, form.has(`${name}Tomorrow`)) : undefined
}

function Choice({ name, legend, options, none, selected, onSelect }: {
  name: string; legend: string; options: [string, string][]; none?: boolean
  selected?: string; onSelect?: (value: string) => void
}) {
  return (
    <fieldset>
      <legend>{legend}</legend>
      <div className="choices">
        {options.map(([value, label], i) => (
          <label key={value}>
            <input type="radio" name={name} value={value}
              {...(onSelect ? { checked: selected === value, onChange: () => onSelect(value) } : { defaultChecked: !none && i === 0 })}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function Times({ now }: { now: number }) {
  return (
    <div className="times">
      <TimeField name="saidAt" label="V1 said this at" value={clock(now)} />
      <TimeField name="nextCheckAt" label="V1 will check again by" ahead />
    </div>
  )
}

/** Plain text, because the browser's own time field may switch to a 12-hour clock that the rest of the desk does not use. */
function TimeField({ name, label, value, optional, ahead }: { name: string; label: string; value?: string; optional?: boolean; ahead?: boolean }) {
  return (
    <div className="field-text">
    <label>
      {label}
      <input
        name={name} defaultValue={value} required={!optional} pattern={TIME_PATTERN} title="A 24-hour time, such as 13:50"
        inputMode="numeric" autoComplete="off" size={6}
      />
    </label>
    {ahead && <label className="tomorrow"><input type="checkbox" name={`${name}Tomorrow`} /> Tomorrow</label>}
    </div>
  )
}
