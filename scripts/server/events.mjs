// Oracle server, every 2 minutes (kd-events.timer): runs the ops "events" check (scripts/ops/ops.mjs MODE=events) when
// the website has new activity, and always once every 10 minutes. Replaces pg_cron -> /api/tick -> GitHub ops.yml
// (moved 8 Dec 2026 so GitHub Actions is used only for CI/backup/reports). Writes a heartbeat the watchdogs read.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import url from 'node:url'
import { db } from '../scheme-bot/lib.mjs'
import { eventsDue } from './lib.mjs'

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..')
const ist = new Date(Date.now() + 5.5 * 3600e3)
const minuteOfDay = ist.getUTCHours() * 60 + ist.getUTCMinutes()

// same test as public.bot_tick_due: an audit_log row by a person after the activity cursor
let activity = false
try {
  const [c] = await db('ops_log?job=eq.activity&key=eq.cursor&select=detail')
  const after = Number(c?.detail?.id ?? 0)
  activity = (await db(`audit_log?actor=not.is.null&id=gt.${after}&select=id&limit=1`)).length > 0
} catch (e) { console.log('activity check', e.message) }

const beat = (key, detail) => db('ops_log?on_conflict=job,key', { method: 'POST',
  headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
  body: JSON.stringify({ job: 'server-heartbeat', key, status: 'ok', detail: { at: new Date().toISOString(), ...detail } }) })

if (!eventsDue({ minuteOfDay, activity })) {
  await beat('events-tick', { ran: false })
  process.exit(0)
}
const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'ops', 'ops.mjs')], {
  cwd: ROOT, env: { ...process.env, MODE: 'events' }, stdio: 'inherit', timeout: 7 * 60e3 })
await beat('events-tick', { ran: true, exit: r.status })
if (r.status === 0) await beat('events', { activity })
process.exit(r.status ?? 1)
