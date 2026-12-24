import type { CSSProperties } from 'react'
import { clock } from './words.ts'

// shortcut: the axis always runs from 13:00 to 16:30 of the synthetic day. Derive it from the shift before using real dates.
const START = Date.parse('2026-12-22T13:00:00+05:30') / 1000
const LENGTH = 3.5 * 3600

/** Only plot a shift when all its times fit the axis. Other dates stay in the text. */
const onAxis = (t: number) => t >= START && t <= START + LENGTH
const across = (t: number) => (t - START) / LENGTH
const at = (t: number) => ({ left: `${across(t) * 100}%` })

/**
 * One commitment. The line rises to its deadline and the light travels along it, so past the peak means late.
 * Hidden from screen readers, because the card says all of it in words.
 */
export function Curve({ dueAt, decisionAt, now }: { dueAt: number; decisionAt: number | null; now: number }) {
  if (!onAxis(now) || !onAxis(dueAt) || (decisionAt !== null && !onAxis(decisionAt))) return null
  const peak = across(dueAt)
  const height = (x: number) => 88 - 74 * Math.exp(-((x - peak) ** 2) / 0.016)
  const line = Array.from({ length: 101 }, (_, i) => `${i ? 'L' : 'M'}${i} ${height(i / 100).toFixed(2)}`).join('')
  const path = <path d={line} vectorEffect="non-scaling-stroke" />
  const nowX = across(now)
  // Use the side farthest from departure for the key. Only the caption can move away from the marker.
  const keyOnLeft = !decisionAt || across(decisionAt) >= 0.5
  const offset = decisionAt && `${across(decisionAt) * 100}%`
  const labelPosition = keyOnLeft
    ? `clamp(8rem, ${offset}, 100% - 2.75rem)`
    : `clamp(2.75rem, ${offset}, 100% - 8rem)`

  return (
    <div className="curve" style={{ '--now': `${nowX * 100}%` } as CSSProperties} aria-hidden="true">
      <div>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none">{path}</svg>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="passed">{path}</svg>
        {decisionAt && <i className="leaves" style={at(decisionAt)} />}
        <i className="light" style={{ left: 'var(--now)', top: `${height(nowX)}%` }} />
      </div>
      <p>
        <span className="axis-key" style={{ translate: 'none', ...(keyOnLeft ? { left: 0 } : { right: 0 }) }}>● Now  ·  ∧ Due</span>
        {decisionAt && <span style={{ left: labelPosition }}>Leaves {clock(decisionAt)}</span>}
      </p>
    </div>
  )
}
