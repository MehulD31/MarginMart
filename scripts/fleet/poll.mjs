// Live vehicle poller (owner, 28 Nov 2026). Reads the Euler Shepherd web API with the owner's login (GitHub secrets EULER_USER /
// EULER_PASS) and writes public.fleet_vehicle (now) + public.fleet_point (route). READ ONLY on Euler's side: it never calls the
// start/stop/lock commands. Started every hour by pg_cron (/api/tick?mode=fleet -> .github/workflows/fleet.yml); runs ~57 minutes,
// one reading a minute. Alerts (low battery, moving at night) go to the KD Telegram group once each (ops_log).
import { db, env, tg } from '../scheme-bot/lib.mjs'
import { alertsFor, dayReportLines, istDay, istMinutes, isNewPoint, movedEnough, parseAnalytics, parseRvd, parseTrip, parseWaypoints, stopAlerts } from './fleet.mjs'

const B = 'https://shepherd.eulermotors.com/api/'
const H = { client: 'web', 'Content-Type': 'application/json', Origin: 'https://shepherd.eulermotors.com' }
const RUN_MIN = Number(process.env.RUN_MINUTES || 57), EVERY_S = Number(process.env.EVERY_SECONDS || 60)
const BACKFILL_DAYS = Math.min(120, Number(process.env.BACKFILL_DAYS || 0))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const say = (text) => tg('sendMessage', { chat_id: env('KD_CHAT_ID'), text, disable_web_page_preview: true })
const done = async (job, key) => (await db(`ops_log?job=eq.${job}&key=eq.${encodeURIComponent(key)}&select=job`)).length > 0
const mark = (job, key, detail = null) => db('ops_log?on_conflict=job,key', { method: 'POST',
  headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ job, key, status: 'ok', detail }) })
const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)

let token = null
async function login() {
  const auth = Buffer.from(`${env('EULER_USER').trim()}:${env('EULER_PASS').trim()}`).toString('base64')
  for (let i = 0; i < 3; i++) {
    const r = await fetch(B + 'v3/user-login', { method: 'POST', headers: { ...H, Authorization: `Basic ${auth}` }, body: '{}' }).catch((e) => ({ ok: false, status: 0, text: async () => e.message }))
    if (r.ok) { const j = await r.json(); if (j.token) return (token = j.token) }
    if (r.status === 401 || r.status === 403) throw new Error(`Euler login refused (${r.status}): password badla?`)
    await sleep(5000 * (i + 1))
  }
  throw new Error('Euler login failed 3 times')
}
async function get(path, q = {}) {
  const u = new URL(B + path); for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v)
  for (let i = 0; i < 2; i++) {
    const r = await fetch(u, { headers: { ...H, Authorization: token } })
    if (r.status === 401 || r.status === 403) { await login(); continue }
    if (!r.ok) throw new Error(`Euler ${path} ${r.status}`)
    return r.json()
  }
  throw new Error(`Euler ${path}: still unauthorised after login`)
}

async function alertOnce(job, key, text) {
  if (await done(job, key)) return
  await say(text)
  await mark(job, key, text.slice(0, 200))
}

/** Copy finished Euler trips of today (and yesterday, for trips that ended after midnight) into fleet_trip. A trip's route points
 * and idle/halt/overspeed minutes are read once, after it ended. Re-running only updates the same rows (trip_id is the key). */
async function syncTrips(list, onDay = null) {
  const now = new Date()
  const from = onDay ? new Date(`${onDay}T00:00:00+05:30`).toISOString() : new Date(`${istDay(new Date(now.getTime() - 86400000))}T00:00:00+05:30`).toISOString()
  const to = onDay ? new Date(`${onDay}T23:59:59+05:30`).toISOString() : now.toISOString()
  let count = 0
  const have = new Map((await db(`fleet_trip?start_at=gte.${from}&select=trip_id,analytics_at`)).map((r) => [r.trip_id, r.analytics_at]))
  for (const v of list) {
    const j = await get('v5/get-trips', { vehicle_ids: `[${v.imei}]`, from, to, page_no: 0, limit: 100, reg_num: v.v_reg_num })
    for (const x of [...(j?.data?.all ?? []), ...(j?.data?.today ?? [])]) {
      const row = parseTrip(x)
      if (!row) continue
      if (!have.get(row.trip_id)) {
        const [wp, an] = await Promise.all([
          get('trips/v1/waypoints', { t_id: row.trip_id, imei: v.imei }).catch(() => null),
          get('v3/trip-analytics', { t_id: row.trip_id, reg_num: v.v_reg_num }).catch(() => null)])
        Object.assign(row, parseAnalytics(an), { waypoints: parseWaypoints(wp), analytics_at: new Date().toISOString() })
      }
      await db('fleet_trip?on_conflict=trip_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(row) })
      count++
    }
  }
  return count
}

/** Once a day after 21:00 IST: one Telegram message with every truck's km, time, battery and sales per km. */
async function maybeDayReport() {
  if (istMinutes() < 21 * 60) return
  const day = today()
  if (await done('fleet-day-report', day)) return
  const r = await db('rpc/fleet_day', { method: 'POST', body: JSON.stringify({ p_day: day }) })
  const vs = (r?.vehicles ?? []).filter((v) => v.vehicle && !/^QA /.test(v.vehicle))
  if (!vs.length) return
  const lines = [`🚚 <b>Aaj ki gaadi report</b> (${day})`, ...vs.flatMap((v) => dayReportLines({ name: v.vehicle, trips: v.trips, plan: v.plan, godown: r.godown })),
    `<i>Poori report: website → Live vehicles</i>`]
  await tg('sendMessage', { chat_id: env('KD_CHAT_ID'), text: lines.join('\n'), parse_mode: 'HTML', disable_web_page_preview: true })
  await mark('fleet-day-report', day, lines.join('\n').slice(0, 200))
}

async function main() {
  try { await login() } catch (e) {
    await alertOnce('fleet-login-fail', today(), `⚠️ Euler (gaadi tracking) login fail: ${e.message}. Website pe live location update nahi hogi.`)
    throw e
  }
  if (BACKFILL_DAYS > 0) {   // one-off: load Euler's past trips (gh workflow run fleet.yml -f backfill_days=90)
    const list = (await get('user-vehicles')).vehicles ?? []
    let n = 0
    for (let d = BACKFILL_DAYS; d >= 1; d--) n += await syncTrips(list, istDay(new Date(Date.now() - d * 86400000)))
    console.log(`backfill done: ${n} trips over ${BACKFILL_DAYS} days`)
    await say(`🚚 Gaadi ki purani trips Euler se aa gayi: ${n} trips, pichhle ${BACKFILL_DAYS} din. Website → Live vehicles.`)
    return
  }
  const shops = (await db('shop?active=eq.true&lat=not.is.null&select=lat,lng&limit=5000')).map((s) => ({ lat: Number(s.lat), lng: Number(s.lng) }))
  const [st] = await db('settings?select=godown_lat,godown_lng,fleet_places&limit=1')
  const godown = st?.godown_lat != null ? { lat: Number(st.godown_lat), lng: Number(st.godown_lng) } : null
  const places = Array.isArray(st?.fleet_places) ? st.fleet_places : []      // known stops: no "khadi hai" alert there
  const still = new Map()
  const end = Date.now() + RUN_MIN * 60000
  let list = [], listAt = 0, fails = 0, tripsAt = 0, tripFails = 0
  const seen = new Map((await db('fleet_vehicle?select=imei,seen_at')).map((r) => [r.imei, r.seen_at]))
  const lastPos = new Map((await db('fleet_point?select=imei,lat,lng&order=at.desc&limit=10')).map((r) => [r.imei, r]))
  const names = new Map()
  while (Date.now() < end) {
    const t0 = Date.now()
    try {
      if (!list.length || t0 - listAt > 15 * 60000) {
        list = (await get('user-vehicles')).vehicles ?? []; listAt = t0
        const ours = await db('fleet_vehicle?select=imei,vehicle:vehicle_id(name)')
        for (const o of ours) names.set(o.imei, o.vehicle?.name)
      }
      for (const v of list) {
        const row = parseRvd(await get('v6/rvd', { imei: v.imei }), { imei: v.imei, euler_id: v.id, reg_no: v.v_reg_num, model: v.v_model })
        if (!row.imei) continue
        // no usable fix (GPS glitch / none): keep the last good position on the page instead of blanking it
        const { lat, lng, ...rest } = row
        await db('fleet_vehicle?on_conflict=imei', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(lat == null || lng == null ? rest : { ...rest, lat, lng }) })
        if (isNewPoint(seen.get(row.imei), row) && movedEnough(lastPos.get(row.imei), row)) {
          await db('fleet_point?on_conflict=imei,at', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
            body: JSON.stringify({ imei: row.imei, at: row.seen_at, lat: row.lat, lng: row.lng, speed: row.speed, soc: row.soc }) })
          seen.set(row.imei, row.seen_at)
          lastPos.set(row.imei, row)
        }
        const label = names.get(row.imei) ? `${names.get(row.imei)} (${row.reg_no})` : row.reg_no
        for (const a of alertsFor({ ...row, label })) await alertOnce(a.job, a.key, a.text)
        // long stop away from every shop and the godown, or far from the godown (only trucks linked to one of ours)
        if (names.get(row.imei)) {
          const r = stopAlerts(still.get(row.imei), row, { shops, godown, places, label })
          still.set(row.imei, r.still)
          for (const a of r.alerts) await alertOnce(a.job, a.key, a.text)
        }
      }
      // every 10 minutes: copy today's finished trips (and yesterday's late ones once in the morning) from Euler
      if (t0 - tripsAt > 10 * 60000) {
        tripsAt = t0
        try { await syncTrips(list); tripFails = 0 } catch (e) {
          tripFails++
          console.log('trip sync failed', e.message)
          if (tripFails === 3) await alertOnce('fleet-trips-fail', today(), `⚠️ Gaadi ki trip report Euler se nahi aa rahi: ${e.message.slice(0, 150)}`)
        }
        await maybeDayReport().catch((e) => console.log('day report failed', e.message))
      }
      fails = 0
    } catch (e) {
      fails++
      console.log('tick failed', e.message)
      if (fails === 5) await alertOnce('fleet-poll-fail', today(), `⚠️ Gaadi tracking 5 minute se update nahi ho rahi: ${e.message.slice(0, 150)}`)
    }
    await sleep(Math.max(1000, EVERY_S * 1000 - (Date.now() - t0)))
  }
  console.log(`fleet poll done: ${list.length} vehicles`)
}
await main()
