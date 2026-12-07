// READ-ONLY probe of the Euler Shepherd trip/charging endpoints (owner, 7 Dec 2026), to build the trip report on real data.
// Same login as the poller. Only GET calls; never start/stop/lock. Writes probe.json (shapes + first rows) for the agent to read.
import fs from 'node:fs'
import { env } from '../scheme-bot/lib.mjs'

const B = 'https://shepherd.eulermotors.com/api/'
const H = { client: 'web', 'Content-Type': 'application/json', Origin: 'https://shepherd.eulermotors.com' }
const auth = Buffer.from(`${env('EULER_USER').trim()}:${env('EULER_PASS').trim()}`).toString('base64')
const lr = await fetch(B + 'v3/user-login', { method: 'POST', headers: { ...H, Authorization: `Basic ${auth}` }, body: '{}' })
const token = (await lr.json()).token
if (!token) throw new Error(`login failed ${lr.status}`)
const out = {}
async function get(name, path, q) {
  const u = new URL(B + path); for (const [k, v] of Object.entries(q ?? {})) u.searchParams.set(k, v)
  try {
    const r = await fetch(u, { headers: { ...H, Authorization: token } })
    const text = await r.text()
    let j = null; try { j = JSON.parse(text) } catch { /* not json */ }
    out[name] = { status: r.status, url: u.pathname + u.search.replace(/reg_num=[^&]+/, 'reg_num=…'), body: j ?? text.slice(0, 500) }
    return j
  } catch (e) { out[name] = { error: String(e.message) }; return null }
}
const vs = (await get('vehicles', 'user-vehicles'))?.vehicles ?? []
const day = process.env.DAY || new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
const from = new Date(`${day}T00:00:00+05:30`).toISOString(), to = new Date(`${day}T23:59:59+05:30`).toISOString()
const v = vs.find((x) => x.v_reg_num === (process.env.REG || 'CG07DJ1091')) ?? vs[0]
const rvd = await get('rvd', 'v6/rvd', { imei: v.imei })
const q = { vehicle_ids: `[${v.imei}]`, from, to, page_no: 0, limit: 50, reg_num: v.v_reg_num }
const t5 = await get('trips_v5', 'v5/get-trips', q)
await get('trips_v3', 'v3/get-trips', q)
await get('live_trips', 'v3/get-live-trips', { vehicle_ids: `[${v.imei}]`, from, to, page_no: 0, limit: 20 })
const trips = [...(t5?.data?.all ?? []), ...(t5?.data?.today ?? [])]
const first = trips[0]
if (first?.trip_id) {
  await get('waypoints', 'trips/v1/waypoints', { t_id: first.trip_id, imei: v.imei })
  await get('trip_analytics', 'v3/trip-analytics', { t_id: first.trip_id, reg_num: v.v_reg_num })
}
const chassis = rvd?.data?.meta?.chassis_number ?? v.chassis_number ?? v.v_chassis_num ?? ''
await get('charging', 'v1/charging/history', { page: 1, limit: 20, chassis, from_date: from, end_date: to })
await get('trips_details', 'v1/vehicles/trips/details', { chassis_number: chassis, _from: from, _to: to })
// keep the file small: trim long arrays
const trim = (x, d = 0) => Array.isArray(x) ? [...x.slice(0, d ? 3 : 6).map((y) => trim(y, d + 1)), ...(x.length > 6 ? [`…${x.length} items`] : [])]
  : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, trim(y, d + 1)])) : x
fs.writeFileSync('probe.json', JSON.stringify({ day, reg: v.v_reg_num, vehicle_keys: Object.keys(v), trips_found: trips.length, out: trim(out) }, null, 1))
console.log('probe done', day, v.v_reg_num, 'trips', trips.length, Object.fromEntries(Object.entries(out).map(([k, x]) => [k, x.status ?? x.error])))
