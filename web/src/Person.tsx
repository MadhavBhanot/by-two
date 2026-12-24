export type Speaker = 'lab' | 'desk' | 'patient'

/** The three people in the story. Faceless on purpose, and always beside a written name. */
const LOOKS = {
  lab: (
    <>
      <path fill="#fff" d="M9 66c1-14 10-20 23-20s22 6 23 20z" />
      <path fill="#a9c6ff" d="M26 46l6 9 6-9-3-2h-6z" />
      <path fill="#c58b68" d="M28 36h8v10l-4 5-4-5z" />
      <ellipse fill="#d29a76" cx="32" cy="28" rx="9.5" ry="11.5" />
      <circle fill="#2a2348" cx="32" cy="11.5" r="5" />
      <path fill="#2a2348" d="M21.5 27c-1-9 4-14 10.5-14s11.5 5 10.5 14c-2-5-5-7-10.5-7s-8.5 2-10.5 7z" />
      <rect fill="#8fc0ff" fillOpacity=".75" stroke="#fff" strokeWidth="1.5" x="22.5" y="25" width="19" height="7.5" rx="3.7" />
    </>
  ),
  desk: (
    <>
      <path fill="#3f6fe0" d="M9 66c1-14 10-20 23-20s22 6 23 20z" />
      <path fill="#dfe9ff" d="M25 46.5l7 7 7-7-3-1.5h-8z" />
      <path fill="#7d4a32" d="M28 36h8v10l-4 4-4-4z" />
      <ellipse fill="#8f573b" cx="32" cy="28" rx="9.5" ry="11.5" />
      <path fill="#1b1730" d="M21.5 28c-1.5-10 3.5-15.5 10.5-15.5S44 18 42.5 28c-1-5-3-7.5-5-8-4 1.5-8 1-11 0-2.5 1.5-4 4-5 8z" />
      <path fill="none" stroke="#fff" strokeWidth="1.8" d="M20.8 28C20 17 25 10.5 32 10.5S44 17 43.2 28M43 32c0 5-3.5 7-8 7" />
      <rect fill="#fff" x="18.8" y="26" width="4" height="7.5" rx="2" />
      <rect fill="#fff" x="41.2" y="26" width="4" height="7.5" rx="2" />
    </>
  ),
  patient: (
    <>
      <path fill="#7a3326" d="M19.5 27c0-9 5-15 12.5-15s12.5 6 12.5 15c0 8 2 11 3 16H16.5c1-5 3-8 3-16z" />
      <path fill="#ffb27d" d="M9 66c1-14 10-20 23-20s22 6 23 20z" />
      <path fill="#fff1df" d="M25 46.5c2 5 12 5 14 0l-3-1.5h-8z" />
      <path fill="#dba284" d="M28 36h8v9c-1.5 3-6.5 3-8 0z" />
      <ellipse fill="#eab798" cx="32" cy="28.5" rx="9.2" ry="11.3" />
      <path fill="#7a3326" d="M22 27c0-8 4-12 10-12s10 4 10 12c-3-1-7-4-9-8-2 4-7 7-11 8z" />
      <path fill="none" stroke="#7a3326" strokeWidth="2" d="M43 48c4 4 5 10 5 18" />
    </>
  ),
}

export function Person({ who }: { who: Speaker }) {
  return <svg className={`person ${who}`} viewBox="0 0 64 64" aria-hidden="true">{LOOKS[who]}</svg>
}
