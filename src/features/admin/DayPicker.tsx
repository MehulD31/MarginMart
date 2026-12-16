import { useEffect, useRef, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad = (n: number) => String(n).padStart(2, '0')
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`
/** 2026-12-13 -> 13/12/2026 */
export const dmy = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`

/** A day-month-year button with a month calendar. `min`/`max` are ISO days; days outside them are greyed out. */
export function DayPicker({ value, min, max, today, label, onPick }: {
  value: string; min: string; max: string; today: string; label: string; onPick: (iso: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [y, setY] = useState(+value.slice(0, 4))
  const [m, setM] = useState(+value.slice(5, 7) - 1)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const off = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc) }
  }, [open])

  const first = (new Date(Date.UTC(y, m, 1)).getUTCDay() + 6) % 7 // Monday first
  const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
  const cells: (number | null)[] = [...Array(first).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)]
  const step = (n: number) => { const t = new Date(Date.UTC(y, m + n, 1)); setY(t.getUTCFullYear()); setM(t.getUTCMonth()) }
  const prevOk = iso(y, m, 1) > min.slice(0, 8) + '01'
  const nextOk = iso(y, m, days) < max.slice(0, 8) + '01'

  return (
    <div ref={box} style={{ position: 'relative' }}>
      <button type="button" className="btn-sm" data-testid="trip-date" aria-haspopup="dialog" aria-expanded={open} aria-label={label}
        onClick={() => { setY(+value.slice(0, 4)); setM(+value.slice(5, 7) - 1); setOpen((o) => !o) }}>
        <CalendarDays size={16} aria-hidden="true" />{dmy(value)}
      </button>
      {open && (
        <div role="dialog" aria-label={label} style={{ position: 'absolute', zIndex: 30, top: 'calc(100% + 6px)', left: 0, width: 292, padding: 12,
          background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 'var(--radius-sm)', boxShadow: '0 12px 32px rgba(15,23,42,.18)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <button type="button" className="btn-sm" aria-label="Previous month" disabled={!prevOk} onClick={() => step(-1)}><ChevronLeft size={16} /></button>
            <strong>{MONTHS[m]} {y}</strong>
            <button type="button" className="btn-sm" aria-label="Next month" disabled={!nextOk} onClick={() => step(1)}><ChevronRight size={16} /></button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, textAlign: 'center' }}>
            {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((w, i) => <span key={i} style={{ fontSize: 12, opacity: 0.6, padding: 4 }}>{w}</span>)}
            {cells.map((d, i) => {
              if (!d) return <span key={i} />
              const s = iso(y, m, d)
              const off = s < min || s > max
              const sel = s === value
              return (
                <button key={i} type="button" disabled={off} aria-pressed={sel} aria-label={dmy(s)}
                  onClick={() => { onPick(s); setOpen(false) }}
                  style={{ padding: '8px 0', borderRadius: 8, border: s === today && !sel ? '1px solid var(--ink)' : '1px solid transparent',
                    background: sel ? 'var(--ink)' : 'transparent', color: sel ? '#fff' : 'var(--ink)', opacity: off ? 0.3 : 1, cursor: off ? 'default' : 'pointer' }}>{d}</button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
