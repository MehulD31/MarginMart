// Scanned parchis (owner, 21 Dec 2026): the manager uploads the day's handwritten parchis as a PDF; an AI reads each page twice (two models),
// and this file does everything that does NOT trust the AI: clean the numbers, check the arithmetic, merge the two readings, flag every doubt,
// and compare the slips with the bills already entered in the app. Pure, so the Vercel function (api/scan-parchi.js) and the page share it,
// and parchiScan.test.js checks it. Money here is in rupees (what is written on paper); the app side converts to paise.

/** "1,200", "₹ 1200/-", "12.50", 12.5, "Rs. 3,162.00" -> number, else null. */
export function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v ?? '').replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '').replace(/\/-?$/, '').replace(/[^\d.\-]/g, '')
  if (!s || s === '-' || s === '.') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}
const r2 = (n) => Math.round(n * 100) / 100
const text = (v, max = 120) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/** One slip as the AI returned it, tidied: numbers are numbers, texts are short, missing parts are null. */
export function cleanSlip(raw) {
  const items = (Array.isArray(raw?.items) ? raw.items : []).map((i) => ({
    item: text(i?.item, 80), qty: num(i?.qty), unit: text(i?.unit, 12) || null, rate: num(i?.rate), amount: num(i?.amount), doubt: !!i?.doubt,
  })).filter((i) => i.item || i.qty !== null || i.amount !== null)
  const paid = String(raw?.paid ?? '').toLowerCase()
  return {
    shop: text(raw?.shop, 80), shopRoman: text(raw?.shop_roman ?? raw?.shopRoman, 80) || null, items, total: num(raw?.total),
    paid: /^(paid|cash|upi|jama)/.test(paid) ? 'paid' : /^(unpaid|udhar|credit|baki|due)/.test(paid) ? 'unpaid' : /part/.test(paid) ? 'part' : null,
    billNo: text(raw?.bill_no ?? raw?.billNo, 20).replace(/[^0-9A-Za-z\-\/]/g, '') || null,
    // how it was paid, as written on the bill: 'online' (the word online / UPI / QR is on the bill), 'credit' (baki / udhar / a balance), 'cash'; null = nothing written
    payment: (() => {
      const p = ['cash', 'online', 'credit', 'cheque'].includes(String(raw?.payment ?? '').toLowerCase()) ? String(raw.payment).toLowerCase() : null
      // "credit" that came only from odd Paid/Bal. numbers (scratch addition, see paidBal) is not credit; a written word (baki, udhar) still is
      const b = num(raw?.balance), pb = paidBal(num(raw?.total), num(raw?.paid_amount ?? raw?.paidAmount), b)
      return p === 'credit' && b !== null && b > 0 && pb.balance === null && !/^(unpaid|udhar|credit|baki|due)/.test(String(raw?.paid ?? '').toLowerCase()) && !String(raw?.balance_text ?? '').trim() ? null : p
    })(),
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(raw?.date ?? '')) ? String(raw.date) : null,
    ...paidBal(num(raw?.total), num(raw?.paid_amount ?? raw?.paidAmount), num(raw?.balance)),
    note: text(raw?.note, 160) || null, doubt: Array.isArray(raw?.doubt) ? raw.doubt.map((d) => text(d, 60)).filter(Boolean).slice(0, 6) : [],
  }
}

/** What the Paid and Bal. boxes really say. A real part payment adds up (paid + balance = total) and a fully unpaid bill has Bal. = total with Paid empty.
 *  Anything else is the writer's scratch addition (bill 629: Total 530, "+280" in Paid, 810 in Bal. = the new total), not a payment: both are dropped, so the bill is full paid. */
export function paidBal(total, paid, balance) {
  if (balance === null || !(balance > 0) || total === null) return { paidAmount: paid, balance }
  const none = paid === null || paid === 0
  const ok = none ? Math.abs(balance - total) <= 1 : Math.abs(paid + balance - total) <= 1
  return ok ? { paidAmount: paid, balance } : { paidAmount: null, balance: null }
}
/** Arithmetic and completeness checks on one slip. Each flag: { code, line?, msg }. Rupee rounding on paper is normal, so line math allows ₹1. */
export function checkSlip(s) {
  const f = []
  if (!s.shop) f.push({ code: 'no_shop', msg: 'Shop name not read' })
  if (!s.items.length) f.push({ code: 'no_items', msg: 'No item lines read' })
  let sum = 0, complete = true
  s.items.forEach((i, n) => {
    if (i.qty !== null && i.rate !== null && i.amount !== null) {
      const calc = i.qty * i.rate
      if (Math.abs(calc - i.amount) > Math.max(1, i.amount * 0.005)) f.push({ code: 'line_math', line: n, msg: `Line ${n + 1}: ${i.qty} × ${i.rate} = ${r2(calc)}, written ${i.amount}` })
    } else if (i.amount === null && i.qty !== null && i.rate !== null) { /* amount can be worked out */ } else if (i.amount === null) {
      f.push({ code: 'line_incomplete', line: n, msg: `Line ${n + 1}: no amount` })
    }
    if (i.qty !== null && i.qty <= 0) f.push({ code: 'line_qty', line: n, msg: `Line ${n + 1}: quantity ${i.qty}` })
    if (i.doubt) f.push({ code: 'line_doubt', line: n, msg: `Line ${n + 1}: reader was unsure` })
    const a = i.amount ?? (i.qty !== null && i.rate !== null ? i.qty * i.rate : null)
    if (a === null) complete = false; else sum += a
  })
  if (s.total === null) f.push({ code: 'no_total', msg: 'Total not read' })
  else if (s.items.length && complete && Math.abs(sum - s.total) > Math.max(1, s.items.length * 0.5)) f.push({ code: 'sum_mismatch', suggest: r2(sum), msg: `Lines add up to ${r2(sum)}, total written ${s.total}` })
  if (s.total !== null && s.total <= 0) f.push({ code: 'total_bad', msg: `Total ${s.total}` })
  if (s.total !== null && s.paidAmount !== null && s.balance !== null && Math.abs(s.paidAmount + s.balance - s.total) > 1) f.push({ code: 'pay_math', msg: `Paid ${s.paidAmount} + balance ${s.balance} is not the total ${s.total}` })
  if (s.total !== null && s.paidAmount !== null && s.paidAmount > s.total + 1) f.push({ code: 'pay_math', msg: `Paid ${s.paidAmount} is more than the total ${s.total}` })
  return f
}

/** The lines' own sum (rupees), using qty × rate where an amount is missing; null when a line cannot be priced. */
export function lineSum(s) {
  let sum = 0
  for (const i of s.items) { const a = i.amount ?? (i.qty !== null && i.rate !== null ? i.qty * i.rate : null); if (a === null) return null; sum += a }
  return r2(sum)
}

// ---------------------------------------------------------------- comparing names

const STOP = new Set(['kirana', 'store', 'stores', 'general', 'daily', 'needs', 'shop', 'the', 'and', 'agency', 'traders', 'trading', 'mart', 'point', 'centre', 'center', 'provision', 'bhilai', 'ji', 'sri', 'shri', 'new'])
const squash = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
const toks = (s) => new Set(String(s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w)))
const bigrams = (s) => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1) } return m }
/** The shop name to compare with: the English-letter reading when the AI gave one (the bill book is in Hindi, the shop list in English). */
const who = (s) => s.shopRoman || s.shop
/** 0..1: how alike two shop names are (shared words, or letters when spelling differs: "Sao Kirana" / "Sahu Kirana"). */
export function nameScore(a, b) {
  const sa = squash(a), sb = squash(b)
  if (!sa || !sb) return 0
  if (sa === sb) return 1
  const ta = toks(a), tb = toks(b)
  let tok = 0
  if (ta.size && tb.size) { let hit = 0; for (const w of ta) if (tb.has(w)) hit++; tok = hit / Math.min(ta.size, tb.size) }
  const ga = bigrams(sa), gb = bigrams(sb); let inter = 0, na = 0, nb = 0
  for (const [g, c] of ga) { inter += Math.min(c, gb.get(g) ?? 0); na += c }
  for (const c of gb.values()) nb += c
  const dice = na + nb ? (2 * inter) / (na + nb) : 0
  return Math.max(tok * 0.95, dice)
}

// ---------------------------------------------------------------- two readings -> one

/** Merge reader A (primary) and reader B (check). Slips are paired by shop-name likeness and total. Anything B read differently is kept as `alt`
 *  so the manager sees both; a slip only B saw, or only A, is flagged. Returns { slips, notes }. */
export function mergeReadings(a, b) {
  const A = (a ?? []).map(cleanSlip), B = (b ?? []).map(cleanSlip)
  const used = new Set(), notes = []
  const out = A.map((s) => {
    let best = -1, bs = 0
    B.forEach((t, j) => {
      if (used.has(j)) return
      let sc = nameScore(who(s), who(t))
      if (s.billNo && t.billNo && s.billNo === t.billNo) sc += 1
      if (s.total !== null && t.total !== null && Math.abs(s.total - t.total) <= 1) sc += 0.5
      if (sc > bs) { bs = sc; best = j }
    })
    const flags = checkSlip(s)
    if (best < 0 || bs < 0.55) { flags.push({ code: 'one_reader', msg: 'Only one reader found this slip' }); return { ...s, flags, alt: null } }
    used.add(best)
    const t = B[best], alt = {}
    if (nameScore(who(s), who(t)) < 0.7) alt.shop = who(t)
    if (s.total !== t.total) alt.total = t.total
    if (s.billNo !== t.billNo && (s.billNo || t.billNo)) { alt.billNo = t.billNo; flags.push({ code: 'readers_differ', msg: `Readers differ on the bill number (${s.billNo ?? '?'} / ${t.billNo ?? '?'})` }) }
    if (s.paidAmount !== t.paidAmount) alt.paidAmount = t.paidAmount
    if (s.payment !== t.payment) {   // one reader saw "online" or a balance and the other did not: the cash figure depends on it
      alt.payment = t.payment
      if (s.payment === 'online' || t.payment === 'online' || s.payment === 'credit' || t.payment === 'credit') flags.push({ code: 'readers_differ', msg: `Readers differ on how it was paid (${s.payment ?? 'nothing written'} / ${t.payment ?? 'nothing written'})` })
    }
    // same lines in a different order (a reader can scramble rows) is agreement, not a disagreement
    const sig = (x) => x.items.map((i) => `${i.qty}|${i.rate}|${i.amount}`).sort().join(';')
    const sameLines = s.items.length === t.items.length && sig(s) === sig(t)
    if (sameLines) { /* agreed */ } else if (s.items.length !== t.items.length) { alt.lines = t.items.length; flags.push({ code: 'readers_lines', msg: `Readers found ${s.items.length} and ${t.items.length} lines` }) }
    else s.items.forEach((i, n) => {
      const j = t.items[n], d = {}
      if (i.qty !== j.qty) d.qty = j.qty
      if (i.rate !== j.rate) d.rate = j.rate
      if (i.amount !== j.amount) d.amount = j.amount
      if (Object.keys(d).length) { alt.items = { ...(alt.items ?? {}), [n]: d }; flags.push({ code: 'readers_differ', line: n, msg: `Line ${n + 1}: readers differ (${Object.entries(d).map(([k, v]) => `${k} ${i[k] ?? '?'} / ${v ?? '?'}`).join(', ')})` }) }
    })
    if (alt.shop || alt.total !== undefined) flags.push({ code: 'readers_differ', msg: `Readers differ${alt.shop ? ` on the shop (${who(s)} / ${alt.shop})` : ''}${alt.total !== undefined ? ` on the total (${s.total ?? '?'} / ${alt.total ?? '?'})` : ''}` })
    return { ...s, flags, alt: Object.keys(alt).length ? alt : null }
  })
  B.forEach((t, j) => { if (!used.has(j)) { notes.push(`Reader B also found "${t.shop || '?'}" ${t.total ?? ''}, reader A did not`); out.push({ ...t, flags: [...checkSlip(t), { code: 'one_reader', msg: 'Only one reader found this slip' }], alt: null, fromB: true }) } })
  return { slips: out, notes }
}

/** How sure to be about a slip: 'ok' (both readers agree, arithmetic holds), 'check' (a flag the manager should look at), 'bad' (something is missing). */
export function confidence(slip) {
  const codes = new Set((slip.flags ?? []).map((f) => f.code))
  if (codes.has('no_total') || codes.has('no_items') || codes.has('no_shop')) return 'bad'
  return codes.size ? 'check' : 'ok'
}

// ---------------------------------------------------------------- slips vs the bills already in the app

/** Compare slips with the day's bills. bills: [{ id, number, shop, total_paise }]. A slip is 'match' (same shop, same total), 'amount' (the shop has a
 *  bill that day for another amount), or 'missing' (no bill for that shop). Bills no slip points at come back as `extra`. Each bill is used once. */
export function matchBills(slips, bills) {
  const left = bills.map((b) => ({ ...b, rupees: b.total_paise / 100 }))
  const take = (b) => left.splice(left.indexOf(b), 1)
  const rows = slips.map((s) => {
    if (s.total === null) return { status: 'unread', bill: null }
    // a shop picked from the list (shopId) is certain; otherwise the written name is compared with the bill's shop name
    const cands = left.map((b) => ({ b, n: s.shopId && b.shop_id && s.shopId === b.shop_id ? 1 : nameScore(who(s), b.shop) })).filter((x) => x.n >= 0.6).sort((x, y) => y.n - x.n)
    const same = cands.find((x) => Math.abs(x.b.rupees - s.total) <= 1)
    if (same) { take(same.b); return { status: 'match', bill: same.b } }
    if (cands.length) { const c = cands[0].b; take(c); return { status: 'amount', bill: c } }
    return { status: 'missing', bill: null }
  })
  return { rows, extra: left }
}

// ---------------------------------------------------------------- one page, two readers, retries

const RETRY_STATUS = new Set([0, 429, 500, 502, 503, 504])

/** Read one page with both readers at the same time. `post(reader, image)` does the HTTP call and returns { status, json }. A busy / rate-limited
 *  answer is retried after a pause (the free AI key is often busy); `wait` is injectable so tests run instantly. If only one reader ever answers,
 *  its slips come back flagged 'one_reader'; if neither does, it throws. */
export async function readPage(post, image, { delays = [6000, 15000, 30000], wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), onStatus = () => {} } = {}) {
  const one = async (reader) => {
    let last = null
    for (let n = 0; n <= delays.length; n++) {
      if (n) { onStatus(`${reader === 'a' ? 'Reader 1' : 'Reader 2'}: AI busy, trying again (${n}/${delays.length})`); await wait(delays[n - 1]) }
      let r
      try { r = await post(reader, image) } catch (e) { r = { status: 0, json: { error: String(e?.message ?? e) } } }
      last = r
      if (r.status === 200 && r.json?.data) return { ok: true, reader, model: r.json.model, ms: r.json.ms, tries: n + 1, data: r.json.data }
      if (!RETRY_STATUS.has(r.status)) break
    }
    return { ok: false, reader, status: last?.status ?? 0, error: last?.json?.error ?? 'failed', tries: delays.length + 1 }
  }
  const [a, b] = await Promise.all([one('a'), one('b')])
  const info = [a, b].map(({ data, ...x }) => x)
  if (!a.ok && !b.ok) { const e = new Error(a.status === 401 || b.status === 401 ? 'LOGIN' : 'BUSY'); e.readers = info; throw e }
  const first = a.ok ? a : b
  let slips, notes
  if (a.ok && b.ok) ({ slips, notes } = mergeReadings(a.data?.slips, b.data?.slips))
  else {
    notes = [`Only reader ${first.reader === 'a' ? 1 : 2} answered`]
    slips = (first.data?.slips ?? []).map((raw) => { const s = cleanSlip(raw); return { ...s, flags: [...checkSlip(s), { code: 'one_reader', msg: 'Second reader did not answer' }], alt: null } })
  }
  return { slips, notes, readers: info, unreadable: (first.data?.unreadable ?? []).map((x) => String(x).slice(0, 120)).slice(0, 6), page_total: num(first.data?.page_total) }
}
// ---------------------------------------------------------------- an unusual rate for an item (catches a misread digit that both readers share)

const itemKey = (t) => String(t ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

/** The usual rate of each item inside this scan: the rate used most often, when the item shows up at least 4 times and that rate is at least 55% of them.
 *  (The writer's 4 looks like a 1: "A.F 140" read as 110 by both readers passes every sum, but it is not what A.F costs on the other bills.) */
export function usualRates(slips) {
  const seen = new Map()
  for (const s of slips) for (const i of s.items) {
    const k = itemKey(i.item)
    if (k.length < 2 || i.rate === null || i.rate <= 0) continue
    const m = seen.get(k) ?? new Map(); m.set(Math.round(i.rate), (m.get(Math.round(i.rate)) ?? 0) + 1); seen.set(k, m)
  }
  const out = new Map()
  for (const [k, m] of seen) {
    const n = [...m.values()].reduce((a, b) => a + b, 0)
    const [rate, c] = [...m.entries()].sort((a, b) => b[1] - a[1])[0]
    if (n >= 4 && c / n >= 0.55) out.set(k, { rate, n, share: c / n })
  }
  return out
}

/** Flags for the lines of one slip whose rate differs from the item's usual rate in this scan. */
export function rateFlags(slip, usual) {
  const f = []
  slip.items.forEach((i, n) => {
    const u = usual.get(itemKey(i.item))
    if (u && i.rate !== null && Math.abs(i.rate - u.rate) > 1) f.push({ code: 'rate_unusual', line: n, suggest: u.rate, msg: `Line ${n + 1}: ${i.item || 'item'} is usually ₹${u.rate} on these bills, written ₹${i.rate}` })
  })
  return f
}
// ---------------------------------------------------------------- how much was cash, credit, online

/** One slip's money split. How it was paid comes from what is written: 'online' / 'credit' (or an unpaid mark, or a balance) / otherwise cash (a blank Paid
 *  column counts as cash, as the manager's own tally does). Online and cash take the Paid amount when one is written (a Rs 10 discount shows there), else the
 *  total; credit is the total not received. Returns rupees { mode, cash, online, credit }. */
export function paySplit(s) {
  const total = s.total ?? 0
  const mode = s.payment ?? (s.paid === 'unpaid' || (s.balance !== null && s.balance > 0 && (s.paidAmount === null || s.paidAmount < total)) ? 'credit' : 'cash')
  const got = s.paidAmount !== null && s.paidAmount >= 0 && s.paidAmount <= total + 1 ? s.paidAmount : null
  const out = (cash, online, credit, cheque = 0) => ({ mode, cash: r2(cash), online: r2(online), credit: Math.max(0, r2(credit)), cheque: r2(cheque) })
  if (mode === 'online') return out(0, got ?? total, 0)
  if (mode === 'cheque') return out(0, 0, total - (got ?? total), got ?? total)
  // cash + online on one bill: "Paid" is the cash part, the rest came online (owner, 22 Dec 2026)
  if (mode === 'mixed') { const cash = got ?? 0; return out(cash, Math.max(0, total - cash), 0) }
  if (mode === 'credit') { const cash = got ?? 0; return out(cash, 0, total - cash) }
  const cash = got ?? total
  return out(cash, 0, total - cash)
}

/** The day's totals over many slips: { cash, online, credit, bills: { cash, online, credit } }. */
export function dayPay(slips) {
  // bills counts each bill under every way money came for it (a cash + online bill counts in both)
  const t = { cash: 0, online: 0, credit: 0, cheque: 0, bills: { cash: 0, online: 0, credit: 0, cheque: 0 } }
  for (const s of slips) {
    const p = paySplit(s)
    t.cash += p.cash; t.online += p.online; t.credit += p.credit; t.cheque += p.cheque
    for (const k of ['cash', 'online', 'credit', 'cheque']) if (p[k] > 0) t.bills[k]++
  }
  return { ...t, cash: r2(t.cash), online: r2(t.online), credit: r2(t.credit), cheque: r2(t.cheque) }
}