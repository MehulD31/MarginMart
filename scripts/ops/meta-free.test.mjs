// 28 Dec 2026 (owner: "the 2-minute check and Telegram should not touch Meta"): the events job runs every 2-10 minutes on the
// Oracle server and must make no Meta (graph.facebook.com) call; DMs and comments come by webhook (MODE=hook).
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
const src = fs.readFileSync(new URL('./ops.mjs', import.meta.url), 'utf8')
const body = (name) => {
  const a = src.indexOf(`async function ${name}() {`)
  const b = src.indexOf('\nasync function ', a + 10)
  return src.slice(a, b < 0 ? undefined : b)
}
describe('Meta calls only where Meta is needed', () => {
  it('the events job never calls Meta, directly or through the DM / comment / key helpers', () => {
    const ev = body('events')
    expect(ev.length).toBeGreaterThan(200)
    for (const s of ['graph.facebook', '${G}/', 'dms()', 'rateComments()', 'metaKey()', 'META_PAGE_TOKEN', 'META_USER_TOKEN']) expect(ev).not.toContain(s)
  })
  it('no Meta call runs at load time (top of the file, before the jobs)', () => {
    const top = src.slice(0, src.indexOf('async function metaKey()'))
    expect(top).not.toContain('await fetch(')
  })
  it('the jobs that do talk to Meta ask for the key themselves', () => {
    for (const j of ['dms', 'rateComments', 'social', 'hook']) expect(body(j)).toContain('metaKey()')
  })
})
