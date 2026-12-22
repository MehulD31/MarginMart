import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { ScanLine } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { must } from '../../shared/api/db'
import { formatPaise } from '../../shared/money'
import { Sheet } from '../../shared/ui/kit'

// The truck's scanned bill book on its Parchis step (owner, 22 Dec 2026: "it automatically goes into parchis and is there; the scan is stored every day").
// Shows the scan saved for this vehicle and day, and its page photos (private bucket "scans", short-lived links).

interface Batch { id: string; day: string; pages: number; slips: number; total_paise: number; file_hash: string; trip_note: string | null; created_at: string }

export function TripScanBook({ date, vehicle }: { date: string; vehicle: string | null }) {
  const [open, setOpen] = useState(false)
  const q = useQuery({ queryKey: ['trip-scan', date, vehicle], enabled: !!vehicle,
    queryFn: async () => {
      const b = await must<Batch[]>(supabase.from('scan_batch').select('id, day, pages, slips, total_paise, file_hash, trip_note, created_at').eq('day', date).eq('vehicle', vehicle!).order('created_at', { ascending: false }).limit(1))
      return b[0] ?? null
    } })
  const pics = useQuery({ queryKey: ['trip-scan-pics', q.data?.id], enabled: open && !!q.data,
    queryFn: async () => {
      const b = q.data!
      const paths = Array.from({ length: b.pages }, (_, n) => `${b.day}/${b.file_hash.slice(0, 12)}/p${n + 1}.jpg`)
      const r = await supabase.storage.from('scans').createSignedUrls(paths, 3600)
      if (r.error) throw r.error
      return (r.data ?? []).map((x) => x.signedUrl).filter(Boolean) as string[]
    } })
  if (!vehicle || q.isLoading) return null
  const b = q.data
  if (!b) return (
    <div className="card row-between" style={{ gap: 8, flexWrap: 'wrap' }} data-testid="trip-scan-none">
      <span className="cell-sub"><ScanLine size={14} aria-hidden="true" /> No scanned parchi book for this trip yet.</span>
      <Link className="btn-sm" to="/admin/scan">Scan parchis</Link>
    </div>)
  return (
    <div className="card row-between" style={{ gap: 8, flexWrap: 'wrap' }} data-testid="trip-scan">
      <span><ScanLine size={14} aria-hidden="true" /> <b>Scanned parchi book</b> · {b.slips} parchi · {b.pages} pages · {formatPaise(b.total_paise)}
        {b.trip_note && <span className="cell-sub"> · {b.trip_note}</span>}</span>
      <button type="button" className="btn-sm" onClick={() => setOpen(true)} data-testid="trip-scan-open">See pages</button>
      <Sheet open={open} title={`Parchi book · ${vehicle}`} onClose={() => setOpen(false)} wide>
        {pics.isLoading ? <p className="cell-sub">Loading pages…</p> : pics.isError ? <p className="alert alert-error">Could not open the pages.</p> : (
          <div className="stack" style={{ gap: 10 }}>{(pics.data ?? []).map((u, n) => (
            <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt={`Parchi page ${n + 1}`} loading="lazy" style={{ width: '100%', height: 'auto', borderRadius: 8 }} /></a>))}</div>)}
      </Sheet>
    </div>)
}
