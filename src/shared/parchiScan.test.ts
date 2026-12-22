import { describe, expect, it } from 'vitest'
import { checkSlip, cleanSlip, confidence, lineSum, dayPay, matchBills, mergeReadings, nameScore, num, paySplit, rateFlags, readPage, usualRates } from './parchiScan.js'

// The 21 Dec sample page (a steel invoice with a handwritten tally): 7 lines, written total 42,311 (printed 42,312, ₹1 rounding).
const tally = {
  shop: 'KD Food', total: '42,311', paid: '',
  items: [
    { item: 'MS pipe', qty: 240, rate: 52.5, amount: 12600 }, { item: 'MS angle', qty: 209.5, rate: 49.5, amount: 10370 },
    { item: 'MS angle', qty: 95, rate: 50.5, amount: 4797 }, { item: 'MS channel', qty: 108.5, rate: 51.5, amount: 5588 },
    { item: 'MS flat', qty: 72, rate: 50.5, amount: 3636 }, { item: 'MS pipe', qty: 57, rate: 52.5, amount: 2992 }, { item: 'MS flat', qty: 48, rate: 48.5, amount: 2328 },
  ],
}

describe('numbers', () => {
  it('reads what people write', () => {
    expect(num('1,200')).toBe(1200); expect(num('₹ 3,162/-')).toBe(3162); expect(num('Rs. 12.50')).toBe(12.5); expect(num(7)).toBe(7)
    expect(num('')).toBeNull(); expect(num('abc')).toBeNull(); expect(num(null)).toBeNull(); expect(num('-')).toBeNull()
  })
})

describe('checking one slip', () => {
  it('accepts the real tally: rupee rounding on paper is not an error', () => {
    const s = cleanSlip(tally)
    expect(s.total).toBe(42311)
    expect(lineSum(s)).toBe(42311)
    expect(checkSlip(s)).toEqual([])
    expect(confidence({ flags: checkSlip(s) })).toBe('ok')
  })
  it('flags a line whose amount does not match qty × rate (a dropped zero)', () => {
    const bad = cleanSlip({ ...tally, items: tally.items.map((i, n) => (n === 0 ? { ...i, amount: 1260 } : i)) })
    const f = checkSlip(bad)
    expect(f.map((x) => x.code)).toContain('line_math')
    expect(f.map((x) => x.code)).toContain('sum_mismatch')
    expect(f.find((x) => x.code === 'line_math')?.line).toBe(0)
  })
  it('flags a wrong total, a missing total, a missing shop', () => {
    expect(checkSlip(cleanSlip({ ...tally, total: 43311 })).map((x) => x.code)).toEqual(['sum_mismatch'])
    expect(checkSlip(cleanSlip({ ...tally, total: null })).map((x) => x.code)).toEqual(['no_total'])
    expect(confidence({ flags: checkSlip(cleanSlip({ ...tally, shop: '' })) })).toBe('bad')
  })
  it('works out a missing amount from qty × rate, and says so when it cannot', () => {
    expect(lineSum(cleanSlip({ items: [{ item: 'x', qty: 10, rate: 5 }], total: 50 }))).toBe(50)
    expect(lineSum(cleanSlip({ items: [{ item: 'x', qty: 10 }], total: 50 }))).toBeNull()
  })
})

describe('shop names', () => {
  it('knows spelling slips', () => {
    expect(nameScore('Sao Kirana', 'Sao Kirana')).toBe(1)
    expect(nameScore('Miral Super Bazar', 'MIRAL SUPER BAZAR')).toBe(1)
    expect(nameScore('Maa Bamleshwari', 'Maa Bamleshwari Kirana')).toBeGreaterThan(0.9)
    expect(nameScore('Kalpna Icecream', 'Kalpana Ice Cream')).toBeGreaterThan(0.8)
    expect(nameScore('Om Juice', 'Rainbow Bar')).toBeLessThan(0.4)
    expect(nameScore('', 'x')).toBe(0)
  })
})

describe('two readers', () => {
  const a = [{ shop: 'Om Juice', total: 8640, items: [{ item: 'Sting', qty: 10, rate: 864, amount: 8640 }] }, { shop: 'Miral Super Bazar', total: 2384, items: [{ item: 'Pepsi', qty: 2, rate: 1192, amount: 2384 }] }]
  it('agreeing readers give clean slips', () => {
    const { slips } = mergeReadings(a, a)
    expect(slips.map((s) => confidence(s))).toEqual(['ok', 'ok'])
  })
  it('shows both values where the readers disagree on a digit', () => {
    const b = [{ ...a[0], total: 3640, items: [{ item: 'Sting', qty: 10, rate: 864, amount: 3640 }] }, a[1]]
    const { slips } = mergeReadings(a, b)
    expect(confidence(slips[0])).toBe('check')
    expect(slips[0].alt).toMatchObject({ total: 3640, items: { 0: { amount: 3640 } } })
    expect(slips[0].flags.map((f) => f.code)).toContain('readers_differ')
    expect(confidence(slips[1])).toBe('ok')
  })
  it('flags a slip only one reader saw, either way round', () => {
    const { slips, notes } = mergeReadings([a[0]], a)
    expect(slips).toHaveLength(2)
    expect(slips[1].fromB).toBe(true)
    expect(slips[1].flags.map((f) => f.code)).toContain('one_reader')
    expect(notes[0]).toContain('Miral')
    expect(mergeReadings(a, [a[0]]).slips[1].flags.map((f) => f.code)).toContain('one_reader')
  })
  it('does not crash on junk', () => {
    expect(mergeReadings(undefined, undefined)).toEqual({ slips: [], notes: [] })
    expect(mergeReadings([null, {}], []).slips).toHaveLength(2)
  })
})

describe('slips against the bills in the app', () => {
  const bills = [
    { id: '1', number: 'KD-00701', shop: 'Om Juice', total_paise: 864000 }, { id: '2', number: 'KD-00702', shop: 'Kalpna Icecream', total_paise: 316200 },
    { id: '3', number: 'KD-00703', shop: 'Sao Kirana', total_paise: 500000 },
  ]
  it('matches on shop and amount, flags a different amount, a missing bill and an extra bill', () => {
    const slips = [{ shop: 'OM JUICE', total: 8640 }, { shop: 'Kalpana Ice Cream', total: 3126 }, { shop: 'Rainbow Bar', total: 900 }]
    const { rows, extra } = matchBills(slips, bills)
    expect(rows.map((r) => r.status)).toEqual(['match', 'amount', 'missing'])
    expect(rows[1].bill?.number).toBe('KD-00702')
    expect(extra.map((b) => b.number)).toEqual(['KD-00703'])
  })
  it('uses each bill once (two slips for one shop need two bills)', () => {
    const { rows } = matchBills([{ shop: 'Om Juice', total: 8640 }, { shop: 'Om Juice', total: 8640 }], bills)
    expect(rows.map((r) => r.status)).toEqual(['match', 'missing'])
  })
  it('an unread total is not a mismatch', () => {
    expect(matchBills([{ shop: 'Om Juice', total: null }], bills).rows[0].status).toBe('unread')
  })
})

describe('one page, two readers, retries', () => {
  const slip = { bill_no: '614', date: '2026-12-21', shop: 'Dubey Pan', items: [{ item: 'Soda', qty: 1, rate: 380, amount: 380 }, { item: 'HOO', qty: 2, rate: 530, amount: 1060 }], total: 1440, paid_amount: null, balance: null }
  const ok = (model: string, slips = [slip]) => ({ status: 200, json: { model, ms: 1000, data: { slips, unreadable: [] } } })
  const busy = { status: 503, json: { error: 'AI busy' } }
  const instant = { delays: [1, 1, 1], wait: async () => {} }
  it('both readers answer: merged, no flags', async () => {
    const r = await readPage(async (rd) => ok(rd === 'a' ? 'm1' : 'm2'), 'img', instant)
    expect(r.slips).toHaveLength(1)
    expect(confidence(r.slips[0])).toBe('ok')
    expect(r.slips[0]).toMatchObject({ billNo: '614', date: '2026-12-21', total: 1440 })
    expect(r.readers.map((x) => x.ok)).toEqual([true, true])
  })
  it('a busy answer is retried, then it works', async () => {
    let n = 0
    const msgs: string[] = []
    const r = await readPage(async (rd) => (rd === 'a' && n++ < 2 ? busy : ok('m')), 'img', { ...instant, onStatus: (m) => msgs.push(m) })
    expect(r.readers[0]).toMatchObject({ ok: true, tries: 3 })
    expect(msgs[0]).toContain('Reader 1')
  })
  it('one reader never answers: its slips come back flagged', async () => {
    const r = await readPage(async (rd) => (rd === 'b' ? busy : ok('m')), 'img', instant)
    expect(r.readers.map((x) => x.ok)).toEqual([true, false])
    expect(r.slips[0].flags.map((f) => f.code)).toContain('one_reader')
    expect(confidence(r.slips[0])).toBe('check')
  })
  it('both fail: throws BUSY, or LOGIN on 401, and does not retry a 401', async () => {
    await expect(readPage(async () => busy, 'img', instant)).rejects.toThrow('BUSY')
    let calls = 0
    await expect(readPage(async () => { calls++; return { status: 401, json: { error: 'x' } } }, 'img', instant)).rejects.toThrow('LOGIN')
    expect(calls).toBe(2)
  })
  it('a network error counts as busy', async () => {
    const r = await readPage(async (rd) => { if (rd === 'a') throw new Error('network'); return ok('m') }, 'img', instant)
    expect(r.readers[0].ok).toBe(false)
  })
})
describe('the same lines in another order', () => {
  const lines = [{ item: 'HOO', qty: 1, rate: 530, amount: 530 }, { item: 'Kashar', qty: 1, rate: 530, amount: 530 }, { item: 'Sting', qty: 4, rate: 262, amount: 1048 }]
  const mk = (items: typeof lines) => ({ shop: 'x', shop_roman: 'Ashish Daily Needs', total: 2108, items })
  it('is not a disagreement (page 5 of the real sample)', () => {
    const { slips } = mergeReadings([mk(lines)], [mk([lines[2], lines[1], lines[0]])])
    expect(slips[0].flags).toEqual([])
    expect(slips[0].alt).toBeNull()
  })
  it('a really different number still is', () => {
    const { slips } = mergeReadings([mk(lines)], [mk([lines[0], lines[1], { ...lines[2], qty: 1, amount: 262 }])])
    expect(slips[0].flags.map((f) => f.code)).toContain('readers_differ')
  })
})

describe('Hindi shop names (the bill book is Hindi, the shop list is English)', () => {
  const hi = (extra = {}) => ({ shop: 'दुबे पान', shop_roman: 'Dubey Pan', total: 1440, items: [{ item: 'Soda', qty: 4, rate: 360, amount: 1440 }], ...extra })
  it('compares the English reading, so a different Hindi spelling is not a disagreement', () => {
    const { slips } = mergeReadings([hi()], [hi({ shop: 'दुबे पान भंडार', shop_roman: 'Dubey Paan' })])
    expect(slips[0].flags).toEqual([])
    expect(slips[0].shop).toBe('दुबे पान')
  })
  it('flags it when the two English readings are different shops', () => {
    const { slips } = mergeReadings([hi()], [hi({ shop_roman: 'Sharma Kirana' })])
    expect(slips[0].alt).toMatchObject({ shop: 'Sharma Kirana' })
  })
  it('matches the slip to the app bill by the English reading', () => {
    const { rows } = matchBills([{ ...cleanSlip(hi()), total: 1440 }], [{ id: 'b', number: 'KD-1', shop: 'Dubey Paan', total_paise: 144000 }])
    expect(rows[0].status).toBe('match')
  })
})
describe('a shop picked from the list is certain', () => {
  it('matches the bill by shop id even when the written name looks nothing like it', () => {
    const { rows } = matchBills([{ shop: 'x', shopRoman: 'Dube Paan', shopId: 's-1', total: 1755 }],
      [{ id: 'b', number: 'KD-9', shop: 'Dubey Pan Bhandar Camp 2', shop_id: 's-1', total_paise: 175500 }, { id: 'c', number: 'KD-10', shop: 'Dube Paan', shop_id: 's-2', total_paise: 175500 }])
    expect(rows[0].bill?.number).toBe('KD-9')
  })
})
describe('an item whose rate is unusual in this scan', () => {
  // 21 Dec: Aquafina is 140 on most bills; bill 620 sold 10 at 130; bill 631 was read as 110 by both readers (the paper says 140).
  const af = (n: number, rate: number) => cleanSlip({ shop: `s${n}`, total: rate, items: [{ item: 'A.F', qty: 1, rate, amount: rate }] })
  const slips = [af(616, 140), af(620, 130), af(629, 140), af(630, 140), af(631, 110)]
  it('finds the usual rate only when one rate clearly dominates', () => {
    expect(usualRates(slips).get('af')).toMatchObject({ rate: 140, n: 5 })
    expect(usualRates(slips.slice(0, 3)).size).toBe(0)                         // too few to say
    expect(usualRates([...slips.slice(0, 2), af(1, 100), af(2, 150), af(3, 120)]).size).toBe(0)  // no clear usual rate
  })
  it('flags the 110, flags the 130 as a check, leaves the 140s alone', () => {
    const u = usualRates(slips)
    expect(rateFlags(slips[4], u).map((x) => x.msg)).toEqual(['Line 1: A.F is usually ₹140 on these bills, written ₹110'])
    expect(rateFlags(slips[1], u)).toHaveLength(1)
    expect(rateFlags(slips[0], u)).toEqual([])
  })
  it('spelling and spaces do not split an item (A.F / a f / AF)', () => {
    const mix = [af(1, 140), af(2, 140), cleanSlip({ items: [{ item: 'a f', rate: 140 }] }), cleanSlip({ items: [{ item: 'AF', rate: 140 }] }), cleanSlip({ items: [{ item: 'A-F', rate: 110 }] })]
    expect(rateFlags(mix[4], usualRates(mix))).toHaveLength(1)
  })
})
describe('how much was cash, credit and online (21 Dec 2026)', () => {
  const REF: Record<number, number> = { 614: 1755, 615: 14050, 616: 280, 617: 530, 618: 2108, 619: 1020, 620: 2205, 621: 525, 622: 525, 623: 1055, 624: 1055, 625: 1775, 626: 710, 627: 710, 628: 7120, 629: 810, 630: 1185, 631: 140, 632: 1055 }
  const day = Object.entries(REF).map(([no, total]) => {
    const n = Number(no)
    return cleanSlip({ bill_no: no, total, payment: [617, 625, 630, 632].includes(n) ? 'online' : n === 615 ? 'credit' : null, paid_amount: n === 630 ? 1175 : null, items: [{ item: 'x', qty: 1, rate: total, amount: total }] })
  })
  it('matches the manager\'s own tally: cash 20,018, online 4,535, credit 14,050', () => {
    const t = dayPay(day)
    expect(t).toMatchObject({ cash: 20018, online: 4535, credit: 14050, bills: { cash: 14, online: 4, credit: 1 } })
    expect(t.cash + t.online + t.credit).toBe(38603)      // 38,613 less the Rs 10 discount on bill 630
  })
  it('a blank Paid column is cash; an unpaid mark or a balance is credit; online takes the paid amount', () => {
    expect(paySplit(cleanSlip({ total: 530 }))).toMatchObject({ mode: 'cash', cash: 530, credit: 0 })
    expect(paySplit(cleanSlip({ total: 14050, paid: 'unpaid' }))).toMatchObject({ mode: 'credit', cash: 0, credit: 14050 })
    expect(paySplit(cleanSlip({ total: 1000, balance: 400, paid_amount: 600 }))).toMatchObject({ mode: 'credit', cash: 600, credit: 400 })
    expect(paySplit(cleanSlip({ total: 1185, payment: 'online', paid_amount: 1175 }))).toMatchObject({ mode: 'online', online: 1175 })
  })
  it('bill 629 (Paid 280, Bal 810, total 810) is a scratch addition, not a payment: full cash (owner, 22 Dec)', () => {
    expect(paySplit(cleanSlip({ total: 810, paid_amount: 280, balance: 810 }))).toMatchObject({ mode: 'cash', cash: 810, credit: 0 })
  })
  it('readers that disagree on online are flagged, and the lines total is offered when a total does not add up', () => {
    const a = { shop_roman: 'X', total: 530, payment: 'online', items: [{ item: 'a', qty: 1, rate: 530, amount: 530 }] }
    const m = mergeReadings([a], [{ ...a, payment: null }])
    expect(m.slips[0].flags.map((f) => f.msg).join()).toContain('how it was paid')
    const f = checkSlip(cleanSlip({ shop_roman: 'Chandel', total: 530, items: [{ item: 'a', qty: 1, rate: 530, amount: 530 }, { item: 'b', qty: 2, rate: 140, amount: 280 }] }))
    expect(f.find((x) => x.code === 'sum_mismatch')).toMatchObject({ suggest: 810 })
  })
})