// Website "Scan parchis": POST { image: base64 jpeg, reader: 'a' | 'b' } -> ONE reader's reading of one page (free Gemini key).
// Needs the caller's Supabase login (admin or manager). The AI key stays here; the browser only gets the result and nothing is saved here.
// The browser calls it twice per page (reader a and reader b, with different models and wording) and merges the two answers with\n// src/shared/parchiScan.js (unit-tested), so one slow or busy model never fails a page: each call walks its own model list and the browser retries.
import { scanSummaryText } from '../src/shared/parchiScanText.js'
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
6. "total" is the number written on the Total line (no commas), null if empty. "paid_amount" is the number written on the Paid line, "balance" the number written on the Bal. line; if Bal. holds a word (baki, udhar, paid, nil) put the word in "balance_text" and leave "balance" null; empty lines are null. The writer sometimes uses these three boxes as scratch addition when a line is added after the total: Total 530, then "+280" in Paid, a line, then 810 in Bal. means the bill is 810 (530 + 280), nobody paid 280. In that case "total" is the final sum (810) and "paid_amount" and "balance" are null.
7. "paid": "paid" or "unpaid" only if the slip says so (paid, cash, UPI, jama / baki, udhar, credit); otherwise null.
8. "item": the Description as written (Roman letters if it is Hindi, e.g. "Sting"), "unit" only if written (peti, case, pcs, kg).
9. If the page holds several bills, return one slip each, top to bottom. Do not merge or split shops.
10. "doubt" (slip level): short notes on anything unclear, e.g. "shop name blurred".
11. This writer's digit 4 is open at the top and often looks like "h", "H", "1" or "L". In Qty, Rate, Amount and Total, read such a mark as 4 when that makes qty x rate = amount and the lines add up to the total (for example rate 140, not 110 or 1110). Before you answer, check every line: if only a different reading of an ambiguous mark makes qty x rate = amount, use that reading and set "doubt": true on that line.
13. "payment": "online" if the word online, ऑनलाइन, UPI, QR, PhonePe, GPay or Paytm is written anywhere on that bill (often small, near the bottom under "Words Rs." or beside the total; this writer spells it loosely, for example "on lien", "on line", "onlin", "o/l"); "cheque" if cheque, chq, चेक or a cheque number is written for that bill; "credit" if the word baki, बाकी, udhar or उधार is written for that bill (for example on the Bal. line); "cash" only if cash or नगद is written; null when nothing like that is written (a blank Paid column is not an answer).
12. In Description, "400" (the 400 ml bottle) is very common and is often misread as HOO, H00, M00, 100, 700 or 1100. When the item starts with such a mark followed by two round zeros, write it as "400". Letters in brackets are flavours: P = Pepsi, D = Dew, M = Mirinda, Mix = mixed. "A.F" = Aquafina, "Kashar" or "Kesor" = Kesar Badam, "Nibos" or "Niboos" = Nimbooz.

Return ONLY JSON of this shape:
{"slips": [{"bill_no": "", "date": null, "shop": "", "shop_roman": "", "items": [{"item": "", "qty": 0, "unit": null, "rate": 0, "amount": 0, "doubt": false}], "total": 0, "paid_amount": null, "balance": null, "balance_text": null, "paid": null, "payment": null, "note": null, "doubt": []}], "page_total": null, "unreadable": []}
"unreadable" lists parts of the page you could not read at all (e.g. "bottom third faded"). If the page has no bill, return {"slips": [], "page_total": null, "unreadable": ["no bill on this page"]}.`
// Reader a: the stronger model first. Reader b: a different model first, plus different wording, so the two make different mistakes.
const CHAIN = { a: ['gemini-3.5-flash', 'gemini-3.1-flash-lite', 'gemini-flash-lite-latest'], b: ['gemini-3.1-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.5-flash'] }
const EXTRA = { a: '', b: '\n\nRead the Total, Paid and Bal. lines first, then each item line from the bottom up. Look at every digit twice before you write it.' }

/** One model reads the page. Returns { ok, model, ms, status, data | error }. */
async function read(model, reader, image, timeoutMs) {
  const t0 = Date.now()
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', signal: AbortSignal.timeout(timeoutMs), headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY },
      body: JSON.stringify({ contents: [{ parts: [{ text: PROMPT + EXTRA[reader] }, { inline_data: { mime_type: 'image/jpeg', data: image } }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: reader === 'a' ? 0 : 0.2 } }) })
    const j = await r.json().catch(() => ({}))
    const t = (j?.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('')
    if (!t) return { ok: false, model, ms: Date.now() - t0, status: r.status, error: String(j?.error?.message ?? 'empty answer').slice(0, 120) }
    return { ok: true, model, ms: Date.now() - t0, status: r.status, data: JSON.parse(t) }
  } catch (e) {
    return { ok: false, model, ms: Date.now() - t0, status: 0, error: e.name === 'TimeoutError' ? 'too slow' : String(e.message).slice(0, 120) }
  }
}

/** After the manager saved a scan: read it back with HIS login (so only a real saved scan can be announced) and send the summary to the Telegram group. */
async function notify(req, res, id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'Bad id' })
  const h = { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')}` }
  const get = (q) => fetch(`${env.SUPABASE_URL}/rest/v1/${q}`, { headers: h }).then((r) => (r.ok ? r.json() : []))
  const [batch] = await get(`scan_batch?id=eq.${id}&select=*`)
  if (!batch) return res.status(404).json({ error: 'Scan not found' })
  const slips = await get(`scan_slip?batch_id=eq.${id}&select=status,outcome,shop_text,shop_roman,total_paise,bill_no,bill_number,bill_total_paise&order=page_no`)
  const t = await fetch(`https://api.telegram.org/bot${env.KD_BOT_TOKEN}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: env.KD_CHAT_ID, text: scanSummaryText(batch, slips), disable_web_page_preview: true }) }).then((r) => r.json()).catch(() => null)
  return res.status(200).json({ sent: !!t?.ok })
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })
  try {
    if (!(await caller(req))) return res.status(401).json({ error: 'Login dobara karo (sirf admin/manager).' })
    const b = typeof req.body === 'string' ? JSON.parse(req.body) : req.body ?? {}
    if (b.notify) return await notify(req, res, String(b.notify))
    const reader = b.reader === 'b' ? 'b' : 'a'
    const image = String(b.image ?? '').replace(/^data:image\/\w+;base64,/, '')
    if (image.length < 2000) return res.status(400).json({ error: 'Page ki photo nahi mili.' })
    if (image.length > 4_000_000) return res.status(413).json({ error: 'Photo bahut badi hai, chhoti karke bhejo.' })
    const t0 = Date.now(), tried = []
    for (const model of CHAIN[reader]) {
      const left = 55_000 - (Date.now() - t0)
      if (left < 6000) break
      const r = await read(model, reader, image, Math.min(26_000, left))
      if (r.ok) return res.status(200).json({ reader, model: r.model, ms: Date.now() - t0, tried, data: r.data })
      tried.push(`${model}:${r.status || r.error}`)
      if (r.status === 429 || r.status === 503) await new Promise((ok) => setTimeout(ok, 1200))
    }
    // every model said busy / quota: tell the browser to wait and retry (it shows "AI busy, retrying")
    return res.status(503).json({ error: 'AI busy', retry: true, tried })
  } catch (e) {
    console.error('scan-parchi', e?.message)
    return res.status(422).json({ error: String(e?.message ?? 'Kuch gadbad hui').slice(0, 200) })
  }
}