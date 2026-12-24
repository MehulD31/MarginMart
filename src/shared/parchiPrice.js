// Price check for scanned parchis (owner, 22 Dec 2026): the item and rate written on a parchi are compared with the app's price list (counter_catalog).
// The manager writes short names ("A.F", "400 (P.D)", "Kashar", "Nibos", "tetra") and gives small discounts, so: an item is matched to every price-list row it
// could mean, and the rate is fine if it is within the discount band of ANY of them. Only a rate outside the band for all candidates is queried, and the
// manager must confirm it or take the list price. An item nobody can match is never queried. Pure; tested in parchiPrice.test.ts.

/** Accepted discount below the list price, and the small allowance above it. A real day: Sting 500 to 525 on a 525 list, Nimbooz 500 on 535, A.F 130 on 140. */
export const BAND = { below: 0.10, above: 0.01 }

const has = (label, re) => re.test(label.toLowerCase())
// [what the manager writes, which price-list rows it can mean]. Rules are tried in order; every matching rule adds its rows.
const RULES = [
  [/\ba\.?\s?f\b|aqua|aava|aquafina|एक्वा/i, (l) => has(l, /aquafina/)],
  [/\b400\b|400\s?m/i, (l) => has(l, /400ml/)],
  [/sting|स्टिंग/i, (l) => has(l, /sting/)],
  [/ka?[sh]+a?r|kesa?r|kesor|केसर|कशर/i, (l) => has(l, /kesar badam/)],
  [/ni?m?bo+[sz]?|nimbu|नींबू|निम्बू|निबू/i, (l) => has(l, /nimbooz/)],
  [/soda|सोडा/i, (l) => has(l, /soda/)],
  [/\bcan\b|केन/i, (l) => has(l, /\bcan\b/)],
  [/tetra|tatra|टेंड|टेन्ड|टेड्|टेट्रा|टेट्र|पेक|पैक/i, (l) => has(l, /tetra/)],
  [/cream\s?bell|creambell|क्रीम\s?बेल|क्रीमबेल/i, (l) => has(l, /creambell/)],
  [/pepsi|पेप्सी/i, (l) => has(l, /pepsi/)], [/7\s?up|सेवन/i, (l) => has(l, /7up/)], [/mirinda|मिरिंडा/i, (l) => has(l, /mirinda/)],
  [/dew|ड्यू/i, (l) => has(l, /dew/)], [/slice|स्लाइस/i, (l) => has(l, /slice/)], [/gatorade|गेटोरेड/i, (l) => has(l, /gatorade/)],
  [/trop|ट्रॉप/i, (l) => has(l, /trop/)],
]
/** A size written on the line narrows the candidates: "1 ltr" / "500 ml" / "250". Only when the narrowed list is not empty. */
const SIZE = [[/1\s?l(tr|t)?\b|1 ?ltr|one litre/i, /1l\b/], [/500\s?m/i, /500ml/], [/250\s?m/i, /250ml/], [/180\s?m/i, /180ml/], [/125\s?m/i, /125ml/], [/330\s?m/i, /330ml/], [/300\s?m/i, /300ml/], [/750\s?m/i, /750ml/]]

/** Price-list rows an item text could mean: [{ variant_id, label, trade_paise }]. Empty = unknown item. */
export function candidates(text, catalog) {
  const t = String(text ?? '')
  const rows = new Map()
  for (const [re, pick] of RULES) if (re.test(t)) for (const r of catalog) if (pick(r.label)) rows.set(r.variant_id ?? r.label, r)
  let list = [...rows.values()]
  for (const [re, size] of SIZE) if (re.test(t)) { const n = list.filter((r) => size.test(r.label.toLowerCase())); if (n.length) list = n }
  return list
}

/** { ok: true } when the rate fits the band of some candidate (or the item is unknown); else { ok: false, suggest } with the closest list price in rupees. */
export function checkRate(text, rate, catalog) {
  if (rate === null || rate === undefined || !(rate > 0)) return { ok: true, known: false }
  const c = candidates(text, catalog)
  if (!c.length) return { ok: true, known: false }
  const prices = [...new Set(c.map((r) => Math.round(r.trade_paise / 100)))]
  if (prices.some((p) => rate >= p * (1 - BAND.below) - 0.5 && rate <= p * (1 + BAND.above) + 1)) return { ok: true, known: true }
  // a per-piece rate is fine too (cans are written "6 x 32" = 6 pieces of a 24 case at 775): within 15% of case price / pieces, and far under the case price
  const perPiece = c.filter((r) => r.units > 1).map((r) => r.trade_paise / 100 / r.units)
  if (perPiece.some((p) => Math.abs(rate - p) <= p * 0.15 + 0.5)) return { ok: true, known: true }
  const near = prices.sort((a, b) => Math.abs(a - rate) - Math.abs(b - rate))[0]
  return { ok: false, known: true, suggest: near, others: prices.filter((p) => p !== near).sort((a, b) => a - b), label: c.find((r) => Math.round(r.trade_paise / 100) === near)?.label ?? '' }
}

/** Flags for the lines of one slip whose rate is outside the price list's band. `okLines` = line numbers the manager already confirmed as written. */
export function priceFlags(slip, catalog, okLines = []) {
  const f = []
  slip.items.forEach((i, n) => {
    if (okLines.includes(n)) return
    const r = checkRate(i.item, i.rate, catalog)
    if (!r.ok) f.push({ code: 'price_list', line: n, suggest: r.suggest, others: r.others, msg: `Line ${n + 1}: price list says ₹${r.suggest} (${r.label})${r.others.length ? ` or ₹${r.others.join(" / ₹")}` : ""}, written ₹${i.rate}` })
  })
  return f
}
