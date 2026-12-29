// Report texts shared by the automatic reports (scripts/ops/ops.mjs) and the instant bot answers (api/_brain.js).
// Pure: numbers in (from ops_daily / ops_weekly), Hinglish text out. Unit-tested in report.test.mjs.
import { item } from './format.mjs'

export const n = (x) => Number(x ?? 0)
export const rs = (paise) => '₹' + (n(paise) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })
export const hi = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })

/** One day's hisaab (night report and /aaj). */
export function dayText(d, title = `🌙 Aaj ka hisaab, ${hi(d.day)}`) {
  const c = d.counter, r = d.route
  const cases = n(c.cases) + n(r.cases)
  const L = [title, '']
  if (!cases && !n(d.collected.cash_paise) && !n(d.collected.upi_paise) && !n(d.collected.cheque_paise)) L.push('Abhi tak koi bikri ya vasooli nahi.')
  else L.push(
    `📦 Kul ${cases} peti · ${rs(n(c.total_paise) + n(r.total_paise))}`,
    `• Counter: ${c.bills} bill, ${c.cases} peti, ${rs(c.total_paise)} (cash ${rs(c.cash_paise)}, UPI ${rs(c.upi_paise)})`,
    `• Route: ${r.bills} bill, ${r.cases} peti, ${rs(r.total_paise)}`,
    `• Vasooli: cash ${rs(d.collected.cash_paise)}, UPI ${rs(d.collected.upi_paise)}${n(d.collected.cheque_paise) ? `, cheque ${rs(d.collected.cheque_paise)} (clear hona baaki)` : ''}`,
    `• Counter margin: ${rs(c.margin_paise)}`)
  if (n(c.below_cost_lines) > 0) L.push(`⚠️ ${c.below_cost_lines} line buy price se kam pe biki. Counter sales page me dekho.`)
  if (d.top_items?.length) L.push('', '🏆 Sabse zyada: ' + d.top_items.map((t) => `${item(t.item)} ${t.cases}`).join(', '))
  const probs = []
  for (const t of d.trucks ?? []) {
    const who = t.vehicle || t.route
    if (['loaded', 'out'].includes(t.status) && !t.closed) probs.push(`${who}: truck abhi tak close nahi hua`)
    else if (t.closed && !t.cash_received) probs.push(`${who}: cash ${rs(t.handed_cash_paise)} abhi receive nahi kiya`)
    if (t.closed && n(t.handed_cash_paise) < n(t.expected_cash_paise)) probs.push(`${who}: cash ${rs(n(t.expected_cash_paise) - n(t.handed_cash_paise))} kam`)
    // Trip closed with cases missing (loaded - sold - came back): red, with the manager's reason.
    if (n(t.short_cases) > 0) probs.push(`🔴 ${who}: ${t.short_cases} peti kam${t.close_note ? ` (${t.close_note})` : ''}`)
  }
  if (probs.length) L.push('', '🚨 Closing:', ...probs.map((p) => '• ' + p))
  if (d.open_orders_tomorrow) L.push('', `📝 Kal ke ${d.open_orders_tomorrow} order taiyaar.`)
  return { text: L.join('\n'), cases }
}

/** Last 7 days (weekly report and /week). */
export function weekText(w, sleeping = [], waLink = () => null) {
  const days = w.days ?? []
  const sum = (f) => days.reduce((a, d) => a + f(d), 0)
  const dc = (d) => n(d.counter.cases) + n(d.route.cases)
  const cases = sum(dc)
  const prev = n(w.prev_week_counter_cases) + n(w.prev_week_route_cases)
  const best = days.reduce((b, d) => (dc(d) > (b ? dc(b) : 0) ? d : b), null)
  const items = new Map()
  for (const d of days) for (const t of d.top_items ?? []) items.set(item(t.item), (items.get(item(t.item)) ?? 0) + n(t.cases))
  const L = [`📊 Hafte ka report (${hi(days[0]?.day ?? w.end)}–${hi(days.at(-1)?.day ?? w.end)})`, '',
    `📦 ${cases} peti${prev ? ` (pichhla hafta ${prev}, ${cases >= prev ? '+' : ''}${Math.round(((cases - prev) / prev) * 100)}%)` : ''}`,
    `💵 Bikri ${rs(sum((d) => n(d.counter.total_paise) + n(d.route.total_paise)))} · vasooli ${rs(sum((d) => n(d.collected.cash_paise) + n(d.collected.upi_paise)))}`,
    `📈 Counter margin ${rs(sum((d) => n(d.counter.margin_paise)))}`,
    `🏪 Nayi dukan: ${n(w.new_shops)}`]
  if (best) L.push(`⭐ Best din: ${hi(best.day)} (${dc(best)} peti)`)
  if (items.size) L.push('', '🏆 Top: ' + [...items].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} ${v}`).join(', '))
  const t = w.today
  if (t?.dues) {
    L.push('', `💰 Udhaar ${rs(t.dues.total_paise)} · overdue ${rs(t.dues.overdue_paise)}`)
    for (const s of t.dues.top.slice(0, 5)) L.push(`• ${s.name}: ${rs(s.balance)}`)
  }
  if (sleeping.length) {
    L.push('', `😴 Ye dukane 10+ din se order nahi kar rahi (${sleeping.length}):`)
    for (const s of sleeping.slice(0, 8)) {
      const link = waLink(s.phone, `Namaste ${s.name}, K.D. Foods se. Kai din se order nahi aaya, koi dikkat hai? Is hafte ke offer ke liye batayein.`)
      L.push(`• ${s.name}${s.locality ? ' · ' + s.locality : ''}: ${s.days} din${link ? '\n  ' + link : ''}`)
    }
  }
  return { text: L.join('\n'), cases }
}

/** Morning cheque block (owner, 14 Dec 2026), from the cheques_due() RPC. null when there is nothing to do. */
export function chequeText(c) {
  if (!c) return null
  const line = (x) => `• ${x.shop}: ${rs(x.amount_paise)} · ${x.bank} ${x.cheque_no}`
  const L = []
  if (c.deposit?.length) {
    L.push(`🏦 Aaj bank me jama karo (${c.deposit.length} cheque, ${rs(c.deposit.reduce((a, x) => a + n(x.amount_paise), 0))}):`)
    for (const x of c.deposit) L.push(line(x) + (n(x.days) < 0 ? ` · date ${hi(x.cheque_date)} nikal gayi (${-n(x.days)} din)` : ''))
  }
  if (c.soon?.length) {
    L.push('', '⏰ Cheque ki date paas hai, dukan se paisa confirm kar lo:')
    for (const x of c.soon) L.push(`${line(x)} · ${hi(x.cheque_date)} (${n(x.days) === 1 ? 'kal' : `${n(x.days)} din`})`)
  }
  if (c.uncleared?.length) {
    L.push('', '❓ Jama kiye 3+ din ho gaye, clear hua? Website → Cheques me Cleared / Bounced dabao:')
    for (const x of c.uncleared) L.push(line(x))
  }
  if (c.expiring?.length) {
    L.push('', '⚠️ 3 mahine me cheque bekaar ho jata hai, turant jama karo:')
    for (const x of c.expiring) L.push(`${line(x)} · date ${hi(x.cheque_date)}`)
  }
  while (L[0] === '') L.shift()
  return L.length ? ['', ...L].join('\n') : null
}

/** Morning bank-statement block (owner, 19 Dec 2026): the statement is uploaded every ~5 days and strikes cheques off the khata.
 *  stmts = [{account, created_at}], pending = credit lines not struck off yet that look like cheques. null when nothing to say.
 *  Fortifit is the old account: only asked for until its first upload; KD Foods every 5 days. */
export function bankText(stmts, pending, today) {
  const last = (a) => (stmts ?? []).filter((s) => s.account === a).map((s) => s.created_at.slice(0, 10)).sort().pop() ?? null
  const days = (d) => Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 864e5)
  const L = []
  const kd = last('kdfoods'), fort = last('fortifit')
  if (!kd) L.push('• KD Foods account ka statement abhi tak upload nahi hua')
  else if (days(kd) > 5) L.push(`• KD Foods statement ${days(kd)} din se upload nahi hua`)
  if (!fort) L.push('• Fortifit account ka purana statement upload karna baaki hai')
  if (n(pending) > 0) L.push(`• ${n(pending)} cheque credit abhi dukan se match nahi hue`)
  return L.length ? ['', '🏦 Bank statement (website → Bank statement):', ...L].join('\n') : null
}
/** One Telegram alert for a bounced cheque (events job, once per cheque). */
export function bounceText(x) {
  return `🔴 Cheque bounce: ${x.shop} · ${rs(x.amount_paise)} · ${x.bank} ${x.cheque_no}${x.reason ? `\nKaaran: ${x.reason}` : ''}\n${rs(x.amount_paise)} wapas dukan ke khata me chadh gaya. Agla maal cash pe do.`
}

/** Telegram note for a GST bill made by itself (shop has a GSTIN), or why it could not be made (owner, 14 Dec 2026). */
export function gstAutoText(b) {
  if (b.status === 'missing') {
    return `⚠️ GST bill nahi bana: parchi ${b.parchi_no} me in items ka HSN / GST rate catalogue me nahi hai: ${(b.items ?? []).join(', ')}.\n→ Catalogue me bharo, phir Counter sales → GST bill.`
  }
  return `🧾 GST bill ${b.number} bana: ${b.buyer?.name ?? '?'} · ${rs(b.total_paise)} (parchi ${b.parchi_no})\nWebsite → GST bills se print / WhatsApp karo.`
}

/** Stock value till now (weekly report), from the stock_value() RPC. At buying price; owner 9 Dec 2026. */
export function stockText(sv) {
  const x = sv?.totals
  if (!x || !n(x.bought_paise)) return null
  const c = (v) => Math.round(n(v) * 10) / 10
  const L = ['', '🏬 Stock ka hisaab (ab tak, khareed bhaav pe)',
    `• Khareeda: ${rs(x.bought_paise)} (${c(x.bought_cases)} peti)`,
    `• Bika: ${rs(x.sold_cost_paise)} (${c(x.sold_cases)} peti)`,
    `• Gaadiyon pe: ${rs(x.truck_paise)} (${c(x.truck_cases)} peti)`,
    `• Godown me bacha: ${rs(x.left_paise)} (${c(x.left_cases)} peti)`]
  L.push(Math.abs(n(x.gap_cases)) < 0.5 ? '✅ Har peti ka hisaab mil gaya' : `⚠️ ${c(x.gap_cases)} peti (${rs(x.gap_paise)}) ka hisaab nahi mila. Sales report → Stock value dekho.`)
  const old = (sv.open_trips ?? []).filter((o) => o.date < (sv.today ?? ''))
  if (old.length) L.push(`🚚 ${old.length} purani trip close nahi hui: ${old.map((o) => `${hi(o.date)} ${o.vehicle ?? ''}`.trim()).join(', ')}`)
  return L.join('\n')
}

/** Night block: field visits to shops that are not buying (owner, 29 Dec 2026), from field_stats(today, today). Empty day = ''. */
const VISIT_HI = { order: 'order mila', later: 'baad me', not_interested: 'mana', other_dealer: 'dusre dealer se', no_owner: 'malik nahi', closed: 'band', other: 'aur' }
export function fieldText(f) {
  if (!f || (!n(f.visits) && !n(f.new_shops) && !(f.people ?? []).some((p) => n(p.orders)))) return ''
  const L = ['', `🚶 Field: <b>${n(f.visits)}</b> visit (${n(f.shops_visited)} dukan) · <b>${n(f.converted)}</b> ne kharida${n(f.converted_paise) ? ` (${rs(f.converted_paise)})` : ''} · nayi dukan ${n(f.new_shops)}`]
  const res = Object.entries(f.results ?? {}).filter(([, c]) => n(c) > 0).sort((a, b) => n(b[1]) - n(a[1]))
  if (res.length) L.push('• ' + res.map(([k, c]) => `${VISIT_HI[k] ?? k} ${c}`).join(', '))
  for (const p of f.people ?? []) L.push(`• ${p.name}: ${n(p.visits)} visit, ${n(p.added)} nayi dukan, ${n(p.orders)} order${n(p.order_paise) ? ` ${rs(p.order_paise)}` : ''}`)
  return L.join('\n')
}
/** Morning "smart" block from insights.analyze(): who to call with their usual order, items running out, untapped shops. */
export function smartText(a, waLink = () => null) {
  if (!a?.kpi?.all?.bills) return null
  const L = ['🧠 Aaj ka smart plan']
  const calls = [...a.callToday, ...a.dueSoon].slice(0, 6)
  if (calls.length) {
    L.push('', '📞 Inko call karo (order ka time ho gaya):')
    for (const s of calls) {
      const usual = s.likely.slice(0, 3).map((l) => `${item(l.label)} ${l.qty}`).join(', ')
      const when = s.gap ? (s.lateBy > 0 ? `${s.lateBy} din late` : s.lateBy === 0 ? 'aaj ki baari' : `${-s.lateBy} din me baari`) : `${s.since} din pehle pehla bill`
      const link = s.phone ? waLink(s.phone, `Namaste ${s.owner ?? s.name} ji, K.D. Foods se. Pichhli baar: ${usual}. Aaj bhej dein?`) : null
      L.push(`• ${s.name}${s.owner ? ' · ' + s.owner : ''} (${when}): ${usual}${s.recommend[0] ? ` + try ${item(s.recommend[0].label)}` : ''}${link ? '\n  ' + link : ''}`)
    }
  }
  const out = a.sold.filter((i) => i.coverDays != null && i.coverDays <= 3).slice(0, 5)
  if (out.length) L.push('', '⏳ Jaldi khatam:', ...out.map((i) => `• ${item(i.label)}: ~${i.coverDays} din (${i.onHand} peti), ${i.reorder} mangao`))
  if (a.deadStock.length) L.push('', `🧊 Bilkul nahi bika (${a.deadStock.length}): ${a.deadStock.slice(0, 4).map((i) => `${item(i.label)} ${i.onHand}`).join(', ')}. Scheme ya best seller ke saath push karo.`)
  if (a.prospects.length) L.push('', `🎯 ${a.totalShops} me se sirf ${a.buyers} dukan kharid rahi hai. Aaj in areas me nayi dukan pakdo: ${[...new Set(a.prospects.map((p) => p.area).filter(Boolean))].slice(0, 4).join(', ')}.`)
  return L.length > 1 ? L.join('\n') : null
}
