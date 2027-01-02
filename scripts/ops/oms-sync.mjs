// Pepsi portal -> MarginMart sync (owner, 13 Nov 2026). READ-ONLY on the portal. Runs as MODE=oms and at the start of the
// morning report. Writes oms_sku / oms_price_change / oms_map / oms_state, then tells Telegram what changed:
// price changes on items we stock, a new order / invoice on the portal, and a failure (never silent).
import { OmsBusy, omsLogin, omsSession, omsSnapshot, omsItems, matchSku, priceChanges, orderEvents, omsReport, orderRows, invoiceLines, withGst, orderLines, specialNews, orderChangeNews, targetRows, targetNews, unbookedInvoices } from './oms.mjs'
import { item } from './format.mjs'

/** Pepsi bills from this day on are booked into Purchases automatically (the day the account moved to K.D. Foods). */
export const AUTO_BOOK_FROM = '2026-12-02'
/** Telegram text for one auto-booked bill (or why it could not be booked). b = oms_book_invoice result. */
export function bookedText(b, lines) {
  const no = esc(b.invoice_no)
  const missing = (b.missing ?? []).map((m) => `▸ ${esc(m.description)}: ${m.qty} peti`)
  if (b.status === 'booked') {
    return [`✅ <b>Pepsi bill ${no}</b> Purchases me apne aap add ho gaya${b.on ? ` (${b.on})` : ''}`,
      `${b.cases} peti · <b>${rs(b.total_paise)}</b> GST ke saath · stock badh gaya`,
      ...(missing.length ? ['⚠️ Ye items catalogue me nahi mile, inka stock nahi badha (Catalogue me item jodo, phir Purchases me edit karo):', ...missing] : [])].join('\n')
  }
  if (b.status === 'same_as') {     // already typed in by hand under another number (owner, 12 Dec 2026): not booked again
    const head = `ℹ️ <b>Pepsi bill ${no}</b> pehle se Purchases me hai (haath se entry <b>${esc(b.typed_as)}</b>), dobara add nahi kiya.`
    if (b.fix?.status === 'fixed') return [head, ...fixLines(b.fix)].join('\n')
    if (b.fix?.status === 'missing') {
      return [head, '⚠️ Ye items catalogue me nahi mile, isliye entry bill ke hisaab se theek nahi hui (Catalogue me item jodo):',
        ...(b.fix.missing ?? []).map((m) => `▸ ${esc(m.description)}: ${m.qty} peti`)].join('\n')
    }
    return [head, '✅ Saari lines bill se milti hain.'].join('\n')
  }
  if (b.status === 'nothing_matched') {
    return [`⚠️ <b>Pepsi bill ${no}</b> add nahi hua: koi bhi item catalogue me nahi mila.`, ...missing, '→ Purchases me haath se entry karo.'].join('\n')
  }
  const ls = (lines ?? []).filter((l) => l.invoice_no === b.invoice_no)
  return [`⚠️ <b>Pepsi bill ${no}</b> apne aap add nahi hua${b.error ? `: ${esc(b.error)}` : ''}.`,
    ls.length ? `${ls.reduce((a, l) => a + l.qty, 0)} peti` : '', '→ Website pe Purchases me haath se entry karo.'].filter(Boolean).join('\n')
}
/** Lines for a purchase made equal to its Pepsi bill (oms_match_purchase 'fixed'): what changed, cases and stock with it. */
function fixLines(f) {
  return ['🔧 Pepsi bill ke hisaab se entry theek kar di (stock bhi):',
    ...(f.changes ?? []).map((c) => `▸ ${esc(item(c.item))}: ${c.from} → <b>${c.to}</b> peti${c.from && c.to && c.cost_from !== c.cost_to ? ` (rate ${rs(c.cost_from)} → ${rs(c.cost_to)})` : ''}`),
    `Ab total <b>${rs(f.total_paise)}</b>`]
}
/** Telegram text for a purchase oms_reconcile() made equal to its Pepsi bill (owner, 12 Dec 2026: website = what Pepsi invoiced). */
export function reconcileText(f) {
  return [`🧾 <b>Purchases ${esc(f.invoice_no)}</b> Pepsi portal bill se alag thi.`, ...fixLines(f)].join('\n')
}
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const rs = (p) => '₹' + Math.round(Number(p ?? 0) / 100).toLocaleString('en-IN')

export async function syncOms({ db, say, env, quick = false }) {
  const user = env('OMS_USER', false), pass = env('OMS_PASS', false)
  if (!user || !pass) { console.log('OMS_USER/OMS_PASS not set; skipping portal sync'); return null }
  const oldUser = env('OMS_OLD_USER', false), oldPass = env('OMS_OLD_PASS', false)
  const [state] = await db('oms_state?id=eq.1&select=*')
  let s
  try {
    s = await omsSession(user, pass, { lastOkAt: state?.ok && state?.synced_at ? Date.parse(state.synced_at) : null, force: process.env.FORCE === '1', waitsSec: quick ? [] : [90, 90, 90] })
    const snap = await omsSnapshot(s)
    const items = omsItems(snap)

    // 1. SKUs + price history
    const prevRows = await db('oms_sku?select=sku_code,price_paise')
    const prev = new Map(prevRows.map((r) => [r.sku_code, r.price_paise]))
    const changes = priceChanges(prev, items)
    const now = new Date().toISOString()
    await db('oms_sku?on_conflict=sku_code', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(items.map((i) => ({ sku_code: i.sku_code, description: i.description, child: i.child, mrp_paise: i.mrp ? Math.round(i.mrp * 100) : null,
        units_per_case: i.units_per_case, gross_weight_kg: i.weight_kg, price_paise: i.price_paise, base_paise: i.base_paise, tax_paise: i.tax_paise, updated_at: now }))) })
    if (changes.length) await db('oms_price_change', { method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(changes.map((c) => ({ sku_code: c.sku_code, old_paise: c.old, new_paise: c.now }))) })

    // 2. our flavour -> portal SKU (auto rows only; a manual choice is never overwritten)
    const ours = await db('variant?select=id,flavour_en,active,pack:pack_id(name_en,mrp_paise,active)&active=eq.true')
    const manual = new Set((await db('oms_map?source=eq.manual&select=variant_id')).map((m) => m.variant_id))
    const maps = []
    for (const v of ours) {
      if (!v.pack?.active || v.pack.name_en.startsWith('QA ') || manual.has(v.id)) continue
      const label = v.flavour_en === v.pack.name_en ? v.pack.name_en : `${v.flavour_en} ${v.pack.name_en}`
      const mrp = v.pack.mrp_paise ? v.pack.mrp_paise / 100 : null
      const m = matchSku(label, mrp, items)
      if (m) maps.push({ variant_id: v.id, sku_code: m.sku_code, source: 'auto', mrp_differs: false, updated_at: now })   // owner 13 Nov: an MRP change is normal (old stock keeps the old rate, new stock comes at the new rate), so it is not a flag
    }
    await db('oms_map?source=eq.auto', { method: 'DELETE', headers: { Prefer: 'return=minimal' } })
    if (maps.length) await db('oms_map?on_conflict=variant_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(maps) })

    // 3. state (credit, delivery days, schemes, orders)
    const events = state?.orders ? orderEvents(state.orders, snap.orders) : []   // first sync: no "new order" spam
    const credit = snap.credit?.available_credit != null ? Math.round(Number(snap.credit.available_credit) * 100) : null
    await db('oms_state?id=eq.1', { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({
      synced_at: now, ok: true, error: null, distributor_code: snap.node, distributor_name: snap.name, credit_paise: credit,
      credit_at: snap.credit?.status_timestamp ? new Date(snap.credit.status_timestamp.replace(' ', 'T') + '+05:30').toISOString() : now,
      pdp: snap.pdp, schemes: snap.schemes, orders: snap.orders, vehicles: snap.vehicles }) })

    // 3b. reports: Pepsi orders and invoice lines for the last 60 days
    const to = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    const from = new Date(Date.now() - 60 * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    const readReports = (sess) => Promise.all([
      omsReport(sess, 'end_to_end_report', from, to, { ship_to_party: '', sales_office: '', sku_description: '', created_by_oms: '' }),
      omsReport(sess, 'order_summary_report', from, to).catch(() => [])])
    const [e2eMain, summaryMain] = await readReports(s)
    // Old account (owner, 2 Dec 2026: the dealership moved from Fortifit to K.D. Foods). Its last orders are still being invoiced, so its
    // orders and invoices keep coming in until its report is empty. Polite login only: never logs anyone out; skipped when busy.
    let e2e = e2eMain, summary = summaryMain
    if (oldUser && oldPass) {
      let o = null
      try {
        o = await omsLogin(oldUser, oldPass, false)
        const [e2, su] = await readReports(o)
        e2e = [...e2eMain, ...e2]; summary = [...summaryMain, ...su]
        console.log(`old portal account: ${e2.length} report rows`)
      } catch (e) { console.log('old portal account skipped:', e.message) } finally { if (o) await o.logout() }
    }
    const oldInv = await db('oms_invoice_line?select=invoice_no,sku_code,incl_gst_paise')
    const ords = orderRows(e2e, summary), lines = withGst(invoiceLines(e2e), items, new Map(oldInv.filter((l) => l.incl_gst_paise != null).map((l) => [`${l.invoice_no}|${l.sku_code}`, Number(l.incl_gst_paise)]))), olines = orderLines(e2e)
    const oldOrders = new Map((await db('oms_order?select=order_no,status,corrected,invoiced,asked,deleted')).map((o) => [o.order_no, o]))
    const knownInv = new Set(oldInv.map((l) => l.invoice_no))
    if (ords.length) await db('oms_order?on_conflict=order_no', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(ords.map((o) => ({ ...o, updated_at: now }))) })
    if (lines.length) await db('oms_invoice_line?on_conflict=invoice_no,sku_code', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(lines) })
    // 3c. Pepsi's Must Bill list and Range progress for this month (own rows only)
    const month = to.slice(0, 7)
    const mine = (r) => [r['Ship To'], r['Ship to Party Code']].some((v) => String(v) === String(snap.node))
    const [mbRows, rgRows] = await Promise.all([omsReport(s, 'must_bill_dbr_target_report', from, to).catch(() => []), omsReport(s, 'range_target_report', `${month}-01`, to).catch(() => [])])
    const targets = targetRows(mbRows.filter(mine), rgRows.filter(mine), month)
    const prevTargets = new Map((await db('oms_target?select=month,parent_sku_code,target_qty,kind&kind=eq.must_bill')).map((t) => [`${t.month}|${t.parent_sku_code}`, Number(t.target_qty) || 0]))
    const targetAlerts = prevTargets.size ? targetNews(prevTargets, targets) : []      // first import: no announcements
    if (targets.length) await db('oms_target?on_conflict=kind,month,parent_sku_code', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(targets.map((t) => ({ ...t, updated_at: now }))) })
    const oldLines = await db('oms_order_line?select=order_no,sku_code,kind,allocated,invoiced&limit=5000')
    const specials = oldLines.length ? specialNews(new Map(oldLines.map((l) => [`${l.order_no}|${l.sku_code}|${l.kind}`, Number(l.invoiced) || Number(l.allocated) || 0])), olines) : []   // first import: no announcements
    if (olines.length) await db('oms_order_line?on_conflict=order_no,sku_code,kind', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(olines.map((l) => ({ ...l, updated_at: now }))) })
    const loadPurchases = async () => (await db(`purchase?purchase_date=gte.${from}&select=invoice_no,purchase_date,purchase_line(qty)`)).map((p) => ({ ...p, cases: (p.purchase_line ?? []).reduce((a, l) => a + l.qty, 0) }))
    // 3d. Pepsi bills go into Purchases by themselves (owner, 7 Dec 2026). Only bills from the K.D. Foods switch on (2 Dec 2026):
    // older ones were typed in by hand under other numbers. The database never books one bill twice.
    const booked = []
    for (const x of unbookedInvoices(lines, await loadPurchases()).filter((x) => x.on && x.on >= AUTO_BOOK_FROM)) {
      try { booked.push(await db('rpc/oms_book_invoice', { method: 'POST', body: JSON.stringify({ p_invoice_no: x.invoice_no }) })) }
      catch (e) { booked.push({ status: 'error', invoice_no: x.invoice_no, error: String(e.message).slice(0, 160) }) }
    }
    // 3e. Purchases = what Pepsi invoiced (owner, 12 Dec 2026): any purchase carrying a portal bill number is made equal to it.
    // Returns only the purchases it changed, so each change reaches Telegram once.
    let fixed = []
    try { fixed = (await db('rpc/oms_reconcile', { method: 'POST', body: '{}' })) ?? [] }
    catch (e) { await say(`⚠️ Purchases ko Pepsi bill se milana fail hua: ${esc(String(e.message).slice(0, 160))}`) }
    const unbooked = unbookedInvoices(lines, await loadPurchases())
    await db('oms_state?id=eq.1', { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ unbooked }) })
    const firstRun = oldOrders.size === 0 && knownInv.size === 0       // don't announce history on the very first import
    const orderNews = firstRun ? [] : orderChangeNews(oldOrders, ords, olines)
    const newInv = firstRun ? [] : [...new Set(lines.map((l) => l.invoice_no))].filter((no) => !knownInv.has(no))

    // 4. Telegram: only what matters, only when it changes
    if (orderNews.length) await say(orderNews.join('\n'), { parse_mode: 'HTML' })
    if (targetAlerts.length) {
      await say([`🎯 <b>Pepsi ne Must Bill target diya / badla</b> (${month})`, ...targetAlerts.map((t) => `▸ ${esc(t.description)}: <b>${t.target_qty}</b> peti`),
        '<i>Isi mahine ke andar bill karna hai. Order me ye items dhyan se daalo.</i>'].join('\n'), { parse_mode: 'HTML' })
    }
    const KIND = { near_expiry: '⏳ Near Expiry', specific_mrp: '🏷 Specific MRP', filler: '📦 Filler' }
    for (const o of specials) {
      await say([`⚠️ <b>Pepsi order ${esc(o.order_no)}</b> me ye alag type ka maal hai:`,
        ...o.items.map((i) => `▸ ${KIND[i.kind]}: ${esc(i.description)}: <b>${i.qty}</b> peti`),
        '<i>Near Expiry peti aate hi expiry check karo aur pehle becho. Specific MRP ka MRP/rate alag ho sakta hai, purchase me dhyan se likho.</i>'].join('\n'), { parse_mode: 'HTML' })
    }
    for (const b of booked) {
      if (b.status === 'exists') continue
      await say(bookedText(b, lines), { parse_mode: 'HTML' })
    }
    for (const f of fixed) await say(reconcileText(f), { parse_mode: 'HTML' })
    const bookedNos = new Set(booked.map((b) => b.invoice_no))
    for (const no of newInv.filter((n) => !bookedNos.has(n))) {
      const ls = lines.filter((l) => l.invoice_no === no)
      await say([`🧾 <b>Pepsi invoice ${esc(no)}</b> · ${ls[0]?.invoiced_on ?? ''}`, `${ls.reduce((a, l) => a + l.qty, 0)} peti · ${rs(ls.reduce((a, l) => a + l.value_paise, 0))} GST se pehle${ls.every((l) => l.incl_gst_paise != null) ? ` · <b>${rs(ls.reduce((a, l) => a + l.incl_gst_paise, 0))}</b> GST ke saath` : ''}`,
        ...ls.slice(0, 25).map((l) => `▸ ${esc(l.description)}: ${l.qty}`), '→ Maal aate hi website pe Purchases me ye invoice entry karo (Pepsi portal page pe bhi dikhega).'].join('\n'), { parse_mode: 'HTML' })
    }
    const mapped = new Map(maps.map((m) => [m.sku_code, m.variant_id]))
    // Price news comes from the stored changes (oms_price_change) after the last announced one, so a sync that stopped half way (1 Jan 2027:
    // the price was saved, the Telegram never went) cannot lose it. Marker: ops_log job oms-price, key sent.
    const [sentMark] = await db('ops_log?job=eq.oms-price&key=eq.sent&select=detail')
    const upto = sentMark?.detail?.upto ?? '2026-12-31T12:00:00Z'
    const stored = await db(`oms_price_change?seen_at=gt.${encodeURIComponent(upto)}&select=sku_code,old_paise,new_paise,seen_at,oms_sku(description)&order=seen_at.asc&limit=500`)
    const ourChanges = stored.filter((c) => mapped.has(c.sku_code) && c.old_paise != null && c.new_paise != null && c.old_paise !== c.new_paise)
      .map((c) => ({ sku_code: c.sku_code, description: c.oms_sku?.description ?? c.sku_code, old: c.old_paise, now: c.new_paise, at: c.seen_at }))
    if (ourChanges.length) {
      await say(['💲 <b>Pepsi ne rate badla</b> (portal, aaj)', ...ourChanges.map((c) =>
        `▸ ${esc(item(c.description))}: ${rs(c.old)} → <b>${rs(c.now)}</b> (${c.now > c.old ? '+' : ''}${rs(c.now - c.old)}/peti)`),
      '<i>Apna selling rate check karo: Pricing &amp; margin.</i>'].join('\n'), { parse_mode: 'HTML' })
    }
    if (stored.length) await db('ops_log?on_conflict=job,key', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ job: 'oms-price', key: 'sent', status: 'ok', detail: { upto: stored.at(-1).seen_at } }) })
    for (const e of events) {
      const what = e.kind === 'new' ? '🆕 Portal pe naya Pepsi order' : e.kind === 'invoiced' ? '🧾 Pepsi ne invoice bana diya' : '🔄 Pepsi order status badla'
      await say([`${what}: <b>${esc(e.key)}</b>`, e.status ? `Status: ${esc(e.status)}${e.from ? ` (pehle ${esc(e.from)})` : ''}` : '',
        e.value ? `Value: ${rs(e.value * 100)}` : '', e.qty ? `Qty: ${e.qty} peti` : '', e.invoice ? `Invoice: ${esc(e.invoice)}` : '',
        e.kind === 'invoiced' ? '→ Maal aate hi Purchases me ye invoice entry karo.' : ''].filter(Boolean).join('\n'), { parse_mode: 'HTML' })
    }
    console.log(`oms sync ok: ${items.length} skus, ${maps.length} mapped, ${changes.length} price changes, ${events.length} order events, credit ${credit}, ${ords.length} orders, ${lines.length} invoice lines, ${unbooked.length} unbooked, ${booked.filter((b) => b.status === 'booked').length} auto-booked (${booked.filter((b) => b.status !== 'booked' && b.status !== 'exists').length} not), ${orderNews.length + newInv.length + specials.length} news (${specials.length} special)`)
    return { items, maps, changes, events, credit, node: snap.node, unbooked }
  } catch (e) {
    if (e instanceof OmsBusy) { console.log('oms sync skipped:', e.message); return null }   // somebody is on the portal: not a failure, nothing logged out, try again later
    await db('oms_state?id=eq.1', { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ ok: false, error: String(e.message).slice(0, 300) }) }).catch(() => {})
    // alert on the first failure only; the watchdog keeps reminding if the data goes stale (> 26 h)
    if (state?.ok !== false) await say(`⚠️ Pepsi portal sync fail: ${String(e.message).slice(0, 200)}\n(Password badla ho to GitHub secret OMS_KD_PASS update karo.)`).catch(() => {})
    throw e
  } finally {
    if (s) await s.logout()   // never leave the single portal session open
  }
}
