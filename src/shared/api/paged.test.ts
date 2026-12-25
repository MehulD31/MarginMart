import { describe, expect, it } from 'vitest'
import { mustAll } from './paged'

// a fake table of n rows that answers like the real database: at most 1000 rows per request
const table = (n: number) => (from: number, to: number) => Promise.resolve({ data: Array.from({ length: Math.min(to, n - 1) - from + 1 }, (_, i) => ({ id: from + i })).filter((r) => r.id < n), error: null })

describe('mustAll reads every page', () => {
  it('gets all 1055 rows (the shops case), not just the first 1000', async () => {
    const rows = await mustAll<{ id: number }>(table(1055))
    expect(rows.length).toBe(1055); expect(rows[1054].id).toBe(1054); expect(new Set(rows.map((r) => r.id)).size).toBe(1055)
  })
  it('works for a short list, an exact multiple of the page, and an empty one', async () => {
    expect((await mustAll(table(40))).length).toBe(40)
    expect((await mustAll(table(2000))).length).toBe(2000)
    expect((await mustAll(table(0))).length).toBe(0)
  })
  it('asks for the right ranges', async () => {
    const asked: [number, number][] = []
    await mustAll((a, b) => { asked.push([a, b]); return table(1500)(a, b) }, 1000)
    expect(asked).toEqual([[0, 999], [1000, 1999]])
  })
  it('a database error stops it and is thrown', async () => {
    await expect(mustAll(() => Promise.resolve({ data: null, error: new Error('boom') }))).rejects.toThrow('boom')
  })
})