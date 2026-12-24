import type { ReactNode, Ref } from 'react'
import type { CaseView, TestState } from '../../shared/api.ts'
import { ACTOR } from './client.ts'
import { Curve } from './Curve.tsx'
import { testName } from './Forms.tsx'
import { Icon, type IconName } from './Icon.tsx'
import { attemptNote, callNow, clock, contactNote, describe, headline, lastChase, lastContact, lateness, nextAction, QUESTION, REVIEW, stageText, TEST_STATE } from './words.ts'

export type FormName = 'check' | 'contact' | 'conflict'

interface Props {
  view: CaseView
  now: number
  /** The page may be out of date. */
  stale: boolean
  heading: Ref<HTMLHeadingElement>
  onBack: () => void
  onForm: (form: FormName) => void
  onTakeOver: () => void
  /** An open form. It takes the place of the two commitments and their buttons. */
  children?: ReactNode
}

export function CaseSheet({ view, now, stale, heading, onBack, onForm, onTakeOver, children }: Props) {
  const { report, case: record, stage } = view
  const [lead, stress] = headline(view, now)
  return (
    <>
      <div className="bar">
        <button type="button" className="quiet back" onClick={onBack}><Icon name="back" /> All follow-ups</button>
        <p><b>{report.orderRef}</b> <i>/</i> {stageText(view)}</p>
        {stage !== 'RELEASED' && <p className="badge"><Icon name="lock" /> Release unconfirmed</p>}
      </div>
      <h2 className="headline" ref={children ? undefined : heading} tabIndex={-1}>{lead} <em>{stress}</em></h2>
      <p className="facts">
        <span>Estimate <b>{clock(report.estimateAt)}</b>{view.estimatePassed && ', now passed'}</span>
        <span>{record.decisionAt ? <>Patient leaves <b>{clock(record.decisionAt)}</b></> : 'Leaving time unknown'}</span>
        <span>Last lab update <b>{clock(record.lastLabAt)}</b></span>
      </p>
      {view.check && view.contact && (
        <p className="mobile-times">
          <span><Icon name="flask" />Lab {view.check.owner} <b>{clock(view.check.dueAt)}</b></span>
          <span><Icon name="phone" />Call {record.deskOwner} <b>{clock(view.contact.promisedFor ?? view.contact.nextAttemptAt)}</b></span>
        </p>
      )}
      {children ? (
        <div className="working">
          {children}
          <Commitments view={view} now={now} />
        </div>
      ) : (
        <>
          <Commitments view={view} now={now} act={{ stale, onForm, onTakeOver }} />
          <Words of={view} withheld={stale} />
        </>
      )}
      <Evidence view={view} stale={stale} onFlag={!children && view.actions.includes('FlagConflict') ? () => onForm('conflict') : undefined} />
      <History view={view} />
    </>
  )
}

/** The two promises that must survive a shift change. Without `act` they only show the times, beside an open form. */
function Commitments({ view, now, act }: Pick<Props, 'view' | 'now'> & { act?: Pick<Props, 'stale' | 'onForm' | 'onTakeOver'> }) {
  const { case: record, check, contact, actions } = view
  const next = nextAction(view, ACTOR, now)
  const chase = lastChase(view)
  const attempt = attemptNote(view, now)
  const immediate = callNow(view, now)
  const callAt = contact?.promisedFor ?? contact?.nextAttemptAt
  const tone = (dueAt?: number) => (dueAt === undefined ? 'settled' : dueAt < now ? 'burning' : '')
  const style = (does: string) => (next?.does === does ? 'action' : 'quiet')
  return (
    <>
      {act && next?.does === 'handover' && (
        <div className="takeover">
          <p><b>{record.deskOwner} owns this case.</b> Take it over to record anything. Both deadlines stay as they are.</p>
          <button type="button" className="action" data-does="AcceptHandover" disabled={act.stale} onClick={act.onTakeOver}>{next.label}</button>
        </div>
      )}
      <div className="commitments">
        <section className={tone(check?.dueAt)}>
          <h3><Icon name="flask" /> Lab check{check && <b>{check.owner}</b>}</h3>
          {check ? (
            <>
              <Curve dueAt={check.dueAt} decisionAt={record.decisionAt} now={now} />
              <p className="when">
                <span className="time">{clock(check.dueAt)}</span>
                <span className={check.dueAt < now ? 'late' : ''}>{lateness(check.dueAt, now) ?? 'Answer expected'}</span>
              </p>
              <p>{QUESTION[check.question]}</p>
              {chase && <p>{chase}</p>}
              {record.dispute && <p>The lab has to settle the conflict before another answer can be recorded.</p>}
            </>
          ) : (
            <p>{view.canSayReleased ? 'Nothing left to check. The lab confirmed the release.' : 'No lab check is open.'}</p>
          )}
          {act && check && actions.includes('RecordCheck') && (
            <button type="button" data-does="RecordCheck" className={style('check')} disabled={act.stale} onClick={() => act.onForm('check')}>
              {next?.does === 'check' ? next.label : check.dueAt < now ? `Follow up with ${check.owner}` : `Record ${check.owner}’s answer`}
            </button>
          )}
        </section>

        <section className={immediate ? '' : tone(callAt)}>
          <h3><Icon name="phone" /> Patient call{contact && <b>{record.deskOwner}</b>}</h3>
          {contact ? (
            <>
              <Curve dueAt={callAt!} decisionAt={record.decisionAt} now={now} />
              <p className="when">
                <span className="time">{contact.promisedFor && <small>by </small>}{clock(callAt!)}</span>
                <span className={!immediate && callAt! < now ? 'late' : ''}>
                  {immediate && !contact.promisedFor ? 'No time promised' : contactNote(contact, now)}
                </span>
              </p>
              {attempt && <p>{attempt}</p>}
            </>
          ) : (
            <p>No further call is open.</p>
          )}
          {view.contactAfterDecision && <p><span className="late">Planned call after departure</span></p>}
          <p>{lastContact(view)}</p>
          {act && actions.includes('RecordContact') && (
            <button type="button" data-does="RecordContact" className={style('contact')} disabled={act.stale} onClick={() => act.onForm('contact')}>
              {next?.does === 'contact' ? next.label : 'Record a call'}
            </button>
          )}
        </section>
      </div>
    </>
  )
}

export function Words({ of: view, withheld }: { of: CaseView; withheld: boolean }) {
  return (
    <figure>
      <figcaption>Suggested words for <b>{view.report.orderRef}</b> if they ask now. Not a record of a call.</figcaption>
      {withheld ? <p>Withheld until this page is up to date.</p> : <blockquote>{view.suggestedWording}</blockquote>}
    </figure>
  )
}

const TEST_ICON: Record<TestState, IconName> = { UNKNOWN: 'unknown', BATCH_WAIT: 'wait', REPEAT: 'repeat', VERIFIED: 'check' }

/** Tests, review and release as separate steps, so finished tests never look like a finished report. */
function Evidence({ view, stale, onFlag }: { view: CaseView; stale: boolean; onFlag?: () => void }) {
  const { report, tests, receipt, case: { dispute }, canSayReleased } = view
  const reviewed = report.review === 'COMPLETE' || report.review === 'NOT_REQUIRED'
  return (
    <section className="evidence">
      <div className="evidence-head">
        <h3>What the lab confirmed</h3>
        {onFlag && <button type="button" className="quiet" disabled={stale} onClick={onFlag}><Icon name="flag" /> Flag a conflict</button>}
      </div>
      <ul>
        {tests.map((t) => (
          <Step key={t.code} icon={TEST_ICON[t.state]} done={t.state === 'VERIFIED'} name={testName(t.code)} state={TEST_STATE[t.state]}
            source={t.confirmedAt !== null && `${t.verifier} at ${clock(t.confirmedAt)}`} />
        ))}
        <Step icon={reviewed ? 'check' : 'wait'} done={reviewed} name="Doctor’s review" state={REVIEW[report.review]} />
        <Step
          icon={canSayReleased ? 'check' : 'lock'} done={canSayReleased} name="Release"
          state={dispute ? 'In dispute' : canSayReleased ? 'Confirmed' : receipt ? 'Needs a fresh check' : 'Unconfirmed'}
          source={receipt && !stale && `${receipt.sourceRef} at ${clock(receipt.releasedAt)}`}
        />
      </ul>
      <p className="ids">Report {report.reportId}, edition {report.edition}. Sample {report.sampleRef}. Opened for {testName(view.case.affectedCode)}.</p>
    </section>
  )
}

function Step({ icon, done, name, state, source }: { icon: IconName; done: boolean; name: string; state: string; source?: string | false | null }) {
  return (
    <li className={done ? 'done' : ''}>
      <Icon name={icon} />
      <span>{name}</span> <b>{state}</b> {source && <small>{source}</small>}
    </li>
  )
}

function History({ view: { history, outreach } }: { view: CaseView }) {
  return (
    <section className="history">
      <h3>History</h3>
      <ol>
        {history.map((item) => (
          <li key={item.requestId}>
            <time>{clock(item.occurredAt)}</time>
            <span>
              {describe(item, outreach)}
              {item.recordedAt !== item.occurredAt && <small> Entered at {clock(item.recordedAt)}.</small>}
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}
