// Oracle server, every 10 minutes (kd-watchdog.timer): checks the KD services and that their data is fresh. A stopped
// unit or stale data -> restart it, and tell the KD group once a day per problem. Writes its own heartbeat, which the
// GitHub watchdog (ops.mjs MODE=watchdog, twice a day) checks from outside, so a dead server is never silent.
import { execFileSync } from 'node:child_process'
import { db, say } from '../scheme-bot/lib.mjs'
import { ageMin, watchdogProblems } from './lib.mjs'

const UNITS = ['kd-fleet.service', 'kd-events.timer', 'kd-pull.timer']
const state = (u) => { try { return execFileSync('systemctl', ['is-active', u]).toString().trim() } catch (e) { return String(e.stdout ?? 'unknown').trim() || 'unknown' } }
const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)

const units = Object.fromEntries(UNITS.map((u) => [u, state(u)]))
let fleetAge = 0, eventsAge = 0
try { fleetAge = ageMin((await db('fleet_vehicle?select=updated_at&order=updated_at.desc&limit=1'))[0]?.updated_at) } catch (e) { console.log('fleet check', e.message) }
try { eventsAge = ageMin((await db('ops_log?job=eq.server-heartbeat&key=eq.events-tick&select=detail'))[0]?.detail?.at) } catch (e) { console.log('events check', e.message) }

const problems = watchdogProblems({ units, fleetAge, eventsAge })
for (const p of problems) {
  if (p.unit) { try { execFileSync('sudo', ['-n', 'systemctl', 'restart', p.unit]) } catch (e) { p.text += ` (restart fail: ${String(e.message).slice(0, 80)})` } }
  const key = `${today}-${p.key}`
  const seen = (await db(`ops_log?job=eq.server-alert&key=eq.${key}&select=job`)).length > 0
  if (!seen) {
    await say(`🖥 Oracle server: ${p.text}`).catch((e) => console.log('alert failed', e.message))
    await db('ops_log?on_conflict=job,key', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ job: 'server-alert', key, status: 'ok', detail: { text: p.text } }) })
  }
}
await db('ops_log?on_conflict=job,key', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
  body: JSON.stringify({ job: 'server-heartbeat', key: 'watchdog', status: 'ok', detail: { at: new Date().toISOString(), units, fleetAge: Math.round(fleetAge), eventsAge: Math.round(eventsAge), problems: problems.length } }) })
console.log(JSON.stringify({ units, fleetAge: Math.round(fleetAge), eventsAge: Math.round(eventsAge), problems: problems.map((p) => p.key) }))
