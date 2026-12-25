// Website "Make GST bill": POST { gstin, refresh? } -> the buyer's real details from the GST number (legal name, trade name, status, address).
// Needs the caller's Supabase login (admin or manager). The lookup service key (GSTIN_API_KEY, gstinapi.in) stays here, never in the browser.
// Order: a bad number is refused for free (checksum), then the cache (30 days), then ONE live lookup, which is cached. No key set = { status: 'nokey' }.
import { validateGstin } from '../src/shared/gst/gstin.js'
import { isFresh, parseLookup } from '../src/shared/gst/gstinLookup.js'
const env = new Proxy({}, { get: (_, k) => String(process.env[k] ?? '').trim() })
async function caller(req) {
  const tok = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
  if (!tok || tok === env.SUPABASE_ANON_KEY) return null
  const h = { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${tok}` }
  const u = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers: h }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
  if (!u?.id) return null
  const p = await fetch(`${env.SUPABASE_URL}/rest/v1/profiles?select=role,active&user_id=eq.${encodeURIComponent(u.id)}`, { headers: h })
    .then((r) => (r.ok ? r.json() : [])).catch(() => [])
  return p[0]?.active && ['admin', 'manager'].includes(p[0].role) ? { tok, h } : null
}
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })
  const who = await caller(req)
  if (!who) return res.status(401).json({ error: 'Login dobara karo (sirf admin/manager).' })
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body) : req.body ?? {}
    const v = validateGstin(String(b.gstin ?? ''))
    if (!v.valid) return res.status(400).json({ status: 'invalid', error: 'GST number sahi nahi hai.' })
    const gstin = v.gstin ?? String(b.gstin).toUpperCase().replace(/\s/g, '')

    const cached = await fetch(`${env.SUPABASE_URL}/rest/v1/gstin_cache?gstin=eq.${gstin}&select=data,fetched_at`, { headers: who.h })
      .then((r) => (r.ok ? r.json() : [])).catch(() => [])
    const hit = cached[0] ?? null
    if (hit && !b.refresh && isFresh(hit.fetched_at)) return res.status(200).json({ status: 'ok', source: 'cache', fetchedAt: hit.fetched_at, details: hit.data })

    const key = env.GSTIN_API_KEY
    if (!key) return res.status(200).json(hit ? { status: 'ok', source: 'stale', fetchedAt: hit.fetched_at, details: hit.data } : { status: 'nokey' })

    const base = (env.GSTIN_API_BASE || 'https://www.gstinapi.in').replace(/\/$/, '')
    const r = await fetch(`${base}/v1/gstin/${gstin}`, { headers: { 'x-api-key': key }, signal: AbortSignal.timeout(15_000) }).catch(() => null)
    const stale = hit ? { status: 'ok', source: 'stale', fetchedAt: hit.fetched_at, details: hit.data } : null
    if (!r) return res.status(200).json(stale ?? { status: 'busy' })
    if (r.status === 404) return res.status(200).json({ status: 'notfound' })
    if (r.status === 402) return res.status(200).json(stale ?? { status: 'nocredits' })
    if (r.status === 401 || r.status === 403) return res.status(200).json(stale ?? { status: 'badkey' })
    if (!r.ok) return res.status(200).json(stale ?? { status: 'busy' })
    const details = parseLookup(await r.json().catch(() => null))
    if (!details) return res.status(200).json(stale ?? { status: 'notfound' })
    details.gstin = gstin
    // keep it (best effort: a cache failure never blocks the bill)
    await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/gstin_cache_put`, { method: 'POST', headers: { ...who.h, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_gstin: gstin, p_data: details }) }).catch(() => null)
    return res.status(200).json({ status: 'ok', source: 'live', fetchedAt: new Date().toISOString(), details })
  } catch (e) {
    console.error('gstin-lookup', e?.message)
    return res.status(422).json({ status: 'error', error: String(e?.message ?? 'Kuch gadbad hui').slice(0, 200) })
  }
}
