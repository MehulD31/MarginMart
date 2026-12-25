// Shop search that forgives spelling (owner, 25 Dec 2026: "in Sanjay d I could not select Welfare Bar": the shop is saved as "Walfare Bar" and the
// search only matched the exact letters). Used by the parchi form, the Scan parchis picker, Orders, Shops, the Dashboard and the Driver app.
// Exact matches come first, exactly as before; spelling variants are added after them, never instead of them. Plain JS, unit-tested (shopSearch.test.ts).

const norm = (s) => String(s ?? '').toLowerCase()
const words = (s) => norm(s).split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean)
/** welfare / walfare / wellfare / welfair -> "wlfr": the consonants of a word without vowels and doubled letters (Latin letters only). */
export const skeleton = (w) => w.replace(/[aeiouy]/g, '').replace(/(.)\1+/g, '$1')
/** Edit distance between a and b, giving up (returns max + 1) once it is over `max`. */
export function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let low = i
    for (let j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); if (cur[j] < low) low = cur[j] }
    if (low > max) return max + 1
    prev = cur
  }
  return prev[b.length]
}
/** Does the typed word q look like the word w (a typo or another spelling of it, or the start of it)? */
export function wordLike(q, w) {
  if (w.includes(q)) return true
  if (q.length < 3 || !/^[\p{L}]+$/u.test(q)) return false
  const sq = skeleton(q), sw = skeleton(w)
  if (sq.length >= 3 && (sw === sq || (q.length >= 4 && sw.startsWith(sq)))) return true
  const max = q.length >= 7 ? 2 : q.length >= 4 ? 1 : 0
  return max > 0 && (distance(q, w, max) <= max || distance(q, w.slice(0, q.length), max) <= max)
}
const fieldsOf = (s) => [s?.name, s?.owner_name, s?.locality, s?.code, s?.address].map(norm).filter(Boolean)
const phoneOf = (s) => String(s?.phone ?? '')
/** 0 name starts with it, 1 a word of the name starts with it, 2 name contains it, 3 owner / phone / area contains it, 4 only a spelling variant, -1 no match. */
export function shopRank(shop, q) {
  const s = norm(q).trim()
  if (!s) return 0
  const name = norm(shop?.name), hay = `${fieldsOf(shop).join(' ')} ${phoneOf(shop)}`
  if (name.startsWith(s)) return 0
  if (words(name).some((w) => w.startsWith(s))) return 1
  if (name.includes(s)) return 2
  if (hay.includes(s)) return 3
  if (/^[\d\s+-]+$/.test(s)) return -1   // a number is a phone / code: exact only
  const terms = words(s)
  if (!terms.length) return -1
  const text = fieldsOf(shop).flatMap(words)
  return terms.every((t) => text.some((w) => wordLike(t, w))) ? 4 : -1
}
/**
 * The shops matching q. keepOrder = the list stays in its own order (a plain filter); otherwise best match first, then A to Z.
 * A plain filter shows spelling variants only when the exact matches are few (so a short common word is not flooded).
 */
export function searchShops(items, q, { get = (x) => x, limit = Infinity, keepOrder = false } = {}) {
  const s = norm(q).trim()
  if (!s) return limit === Infinity ? items : items.slice(0, limit)
  const ranked = items.map((x) => ({ x, r: shopRank(get(x), s) })).filter((e) => e.r >= 0)
  const exact = ranked.filter((e) => e.r < 4).length
  const use = keepOrder && exact >= 8 ? ranked.filter((e) => e.r < 4) : ranked
  const out = keepOrder ? use : use.sort((a, b) => a.r - b.r || String(get(a.x)?.name ?? '').localeCompare(String(get(b.x)?.name ?? ''), 'en', { sensitivity: 'base', numeric: true }))
  return out.slice(0, limit).map((e) => e.x)
}
