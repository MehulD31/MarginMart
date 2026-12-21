// Website "Scan parchis": POST { image: base64 jpeg, page?: n } -> one page read by TWO Gemini models (free key), merged and checked.
// Needs the caller's Supabase login (admin or manager). The AI key stays here; the browser only gets the result and nothing is saved here.
// The merge, the arithmetic checks and the bill comparison are in src/shared/parchiScan.js (unit-tested); this file only talks to the AI.
import { mergeReadings, cleanSlip, checkSlip } from '../src/shared/parchiScan.js'
const env = new Proxy({}, { get: (_, k) => String(process.env[k] ?? '').trim() })

async function caller(req) {
  const tok = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
  if (!tok || tok === env.SUPABASE_ANON_KEY) return null
  const h = { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${tok}` }
  const u = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers: h }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
  if (!u?.id) return null
  const p = await fetch(`${env.SUPABASE_URL}/rest/v1/profiles?select=role,active&user_id=eq.${encodeURIComponent(u.id)}`, { headers: h })
    .then((r) => (r.ok ? r.json() : [])).catch(() => [])
  return p[0]?.active && ['admin', 'manager'].includes(p[0].role) ? p[0] : null
}

export const PROMPT = `You are reading ONE photographed page of the KD Foods bill book ("parchi"). K.D. Foods is a wholesale drinks dealer in Bhilai, India (Pepsi, 7UP, Mirinda, Mountain Dew, Sting, Slice, Tropicana, Nimbooz, Aquafina, Gatorade, Creambell milk drinks), selling in cases (peti) and pieces.
The page is a printed form: "No." (red, printed) top left, "Date", "Shri" (the shop's name, handwritten, usually Hindi), "Add", "Mob.", then a table Sl / Description / Qty / Rate / Amount (up to 12 lines), then Total, Paid, Bal. at the bottom right. Normally one page = one shop's bill. Writing is Hindi, English or a mix; read Devanagari digits as normal digits.

Rules, follow exactly:
1. Copy only what is written. NEVER invent or "fix" a number. If you cannot read a digit, give your best reading and set "doubt": true on that line.
2. Copy numbers as written even if qty x rate does not equal the amount; set "doubt": true on that line when they do not agree.
3. Struck-through text is cancelled: leave it out. Printed text of the form (KD FOODS, address, GSTIN, column names) is never data.
4. "bill_no" is the red number printed at "No."; "date" is the handwritten date as YYYY-MM-DD (day/month/year, year 20xx), null if unreadable.
5. "shop" is exactly what is written after "Shri" (keep Hindi as written, add the Roman-letter reading in "shop_roman").
6. "total" is the number written on the Total line (no commas), null if empty. "paid_amount" is the number written on the Paid line, "balance" the number written on the Bal. line; if Bal. holds a word (baki, udhar, paid, nil) put the word in "balance_text" and leave "balance" null; empty lines are null.
7. "paid": "paid" or "unpaid" only if the slip says so (paid, cash, UPI, jama / baki, udhar, credit); otherwise null.
8. "item": the Description as written (Roman letters if it is Hindi, e.g. "Sting"), "unit" only if written (peti, case, pcs, kg).
9. If the page holds several bills, return one slip each, top to bottom. Do not merge or split shops.
10. "doubt" (slip level): short notes on anything unclear, e.g. "shop name blurred".

Return ONLY JSON of this shape:
{"slips": [{"bill_no": "", "date": null, "shop": "", "shop_roman": "", "items": [{"item": "", "qty": 0, "unit": null, "rate": 0, "amount": 0, "doubt": false}], "total": 0, "paid_amount": null, "balance": null, "balance_text": null, "paid": null, "note": null, "doubt": []}], "page_total": null, "unreadable": []}
"unreadable" lists parts of the page you could not read at all (e.g. "bottom third faded"). If the page has no bill, return {"slips": [], "page_total": null, "unreadable": ["no bill on this page"]}.`
/** One model reads the page. Returns { ok, model, ms, data | error }. One retry after a rate limit (the free key answers 429 when busy). */
async function read(model, image, timeoutMs) {
  const t0 = Date.now()
  for (const attempt of [0, 1]) {
    if (attempt) await new Promise((ok) => setTimeout(ok, 3000))
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST', signal: AbortSignal.timeout(timeoutMs), headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY },
        body: JSON.stringify({ contents: [{ parts: [{ text: PROMPT }, { inline_data: { mime_type: 'image/jpeg', data: image } }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0 } }) })
      if (r.status === 429 && !attempt) continue
      const j = await r.json().catch(() => ({}))
      const t = (j?.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('')
      if (!t) return { ok: false, model, ms: Date.now() - t0, error: `${r.status} ${JSON.stringify(j?.error ?? j).slice(0, 140)}` }
      return { ok: true, model, ms: Date.now() - t0, data: JSON.parse(t) }
    } catch (e) {
      if (attempt) return { ok: false, model, ms: Date.now() - t0, error: e.name === 'TimeoutError' ? 'too slow' : String(e.message).slice(0, 120) }
    }
  }
  return { ok: false, model, ms: Date.now() - t0, error: 'busy' }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })
  try {
    if (!(await caller(req))) return res.status(401).json({ error: 'Login dobara karo (sirf admin/manager).' })
    const b = typeof req.body === 'string' ? JSON.parse(req.body) : req.body ?? {}
    const image = String(b.image ?? '').replace(/^data:image\/\w+;base64,/, '')
    if (image.length < 2000) return res.status(400).json({ error: 'Page ki photo nahi mili.' })
    if (image.length > 4_000_000) return res.status(413).json({ error: 'Photo bahut badi hai, chhoti karke bhejo.' })
    // two different models read the same page at the same time; the second only checks the first
    const [a, c] = await Promise.all([read('gemini-3.5-flash', image, 50000), read('gemini-3.1-flash-lite', image, 50000)])
    const first = a.ok ? a : c.ok ? c : null
    if (!first) return res.status(502).json({ error: 'AI abhi busy hai, 1 minute baad dobara try karo.', readers: [a, c].map(({ data, ...x }) => x) })
    const second = first === a ? (c.ok ? c : null) : null
    const { slips, notes } = second ? mergeReadings(first.data?.slips, second.data?.slips) : { slips: (first.data?.slips ?? []).map((s) => { const x = cleanSlip(s); return { ...x, flags: [...checkSlip(x), { code: 'one_reader', msg: 'Second reader was not available' }], alt: null } }), notes: [] }
    return res.status(200).json({
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(first.data?.date ?? '')) ? first.data.date : null,
      page_total: Number.isFinite(Number(first.data?.page_total)) ? Number(first.data.page_total) : null,
      unreadable: (first.data?.unreadable ?? []).map((x) => String(x).slice(0, 120)).slice(0, 6), slips, notes,
      readers: [a, c].map(({ data, ...x }) => x), raw: b.debug ? { a: a.data ?? null, b: c.data ?? null } : undefined,
    })
  } catch (e) {
    console.error('scan-parchi', e?.message)
    return res.status(422).json({ error: String(e?.message ?? 'Kuch gadbad hui').slice(0, 200) })
  }
}
