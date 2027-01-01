import { useId } from 'react'

const CLOUD = 'M16.5 50 A9.5 9.5 0 0 1 12.99 31.67 A14 14 0 0 1 38.32 20.49 A10.5 10.5 0 0 1 51.88 32.07 A9.5 9.5 0 0 1 47.5 50 Z'
const LIP = 'M14 44 Q32 49 50 44'

/** tnega's mark, the soft cloud (tnega's app.md, "Mark"), shaded with the `--d-cloud-*` tokens. */
export function Cloud({ size = 22 }: { size?: number }) {
  const shade = `d-cloud-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  return (
    <svg className="d-cloud" width={size} height={size} viewBox="8 14 48 40" aria-hidden focusable="false">
      <defs>
        <linearGradient id={shade} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" className="d-cloud-top" />
          <stop offset="1" className="d-cloud-bottom" />
        </linearGradient>
      </defs>
      <path d={CLOUD} fill={`url(#${shade})`} />
      <path d={LIP} className="d-cloud-lip" fill="none" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  )
}
