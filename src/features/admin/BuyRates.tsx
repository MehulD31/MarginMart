import { useState } from 'react'
import { formatPaise } from '../../shared/money'
import type { RateRow } from './callRates'

const SHOW = 3
const short = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

const chip = (bg: string, fg: string): React.CSSProperties => ({
  background: bg, color: fg, fontSize: 10.5, fontWeight: 700, padding: '1px 6px', borderRadius: 999, whiteSpace: 'nowrap',
})

/** "Rate they pay": last rate per case for each product this shop bought, so the caller never quotes lower. */
export function BuyRates({ rows }: { rows: RateRow[] }) {
  const [all, setAll] = useState(false)
  if (!rows.length) return null
  const shown = all ? rows : rows.slice(0, SHOW)
  return (
    <div
      data-testid="buy-rates"
      style={{ marginTop: 6, background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 8, padding: '6px 8px', maxWidth: '100%', boxSizing: 'border-box' }}
    >
      <div style={{ fontSize: 11, fontWeight: 700, color: '#92400e', marginBottom: 3 }}>💰 Rate they pay (₹ per case) · don’t quote lower</div>
      {shown.map((r) => (
        <div key={r.key} data-testid="buy-rate-row" style={{ display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap', padding: '2px 0', fontSize: 12.5 }}>
          <span style={{ flex: '1 1 120px', minWidth: 0, overflowWrap: 'anywhere', color: '#334155' }}>{r.name}</span>
          <strong style={{ color: '#78350f' }}>{formatPaise(r.rate)}</strong>
          {r.delta != null && r.delta < 0 && <span style={chip('#fef3c7', '#b45309')}>{formatPaise(-r.delta)} below list</span>}
          {r.delta != null && r.delta > 0 && <span style={chip('#dcfce7', '#166534')}>{formatPaise(r.delta)} above list</span>}
          {r.paidUp != null && <span style={chip('#f1f5f9', '#475569')}>paid up to {formatPaise(r.paidUp)}</span>}
          <span style={{ fontSize: 10.5, color: '#94a3b8' }}>{r.qty} · {short(r.at)}</span>
        </div>
      ))}
      {rows.length > SHOW && (
        <button type="button" onClick={() => setAll((v) => !v)} data-testid="buy-rates-more" style={{ background: 'transparent', border: 0, boxShadow: 'none', minHeight: 0, width: 'auto', padding: '2px 0', marginTop: 2, fontSize: 11.5, color: '#b45309', fontWeight: 600, cursor: 'pointer' }}>
          {all ? 'Show less' : `Show all ${rows.length}`}
        </button>
      )}
    </div>
  )
}
