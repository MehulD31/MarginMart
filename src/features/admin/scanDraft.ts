import { openDB } from 'idb'

// Scan parchis (owner, 22 Dec 2026: "I was editing, checked many, switched tab to Shops, came back and all were gone"):
// the scan in progress (page photos, readings, every edit and tick) is kept in the browser's IndexedDB while you work,
// so leaving the page, a refresh or a closed tab loses nothing. It is cleared when the scan is saved or "Delete this PDF" is tapped.
// IndexedDB, not localStorage: 19 page photos are about 6 MB, more than localStorage holds.

export interface ScanDraft<P, S> { v: 1; at: number; day: string; vehicle: string; file: { name: string; hash: string }; pages: P[]; slips: S[] }

const db = () => openDB('mm-scan', 1, { upgrade(d) { d.createObjectStore('draft') } })

export async function loadScanDraft<P, S>(): Promise<ScanDraft<P, S> | null> {
  try { const d = (await (await db()).get('draft', 'current')) as ScanDraft<P, S> | undefined; return d?.v === 1 && d.pages?.length ? d : null } catch { return null }
}
export async function saveScanDraft<P, S>(d: Omit<ScanDraft<P, S>, 'v' | 'at'>) {
  try { await (await db()).put('draft', { ...d, v: 1, at: Date.now() }, 'current') } catch { /* private window or storage full: work goes on, only the safety copy is missing */ }
}
export async function clearScanDraft() {
  try { await (await db()).delete('draft', 'current') } catch { /* nothing to clear */ }
}
