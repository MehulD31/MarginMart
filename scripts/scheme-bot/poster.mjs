// Poster from the owner's OWN offer text: "/poster <offer text>" in the KD group -> AI only splits the text into poster fields
// (every number and name stays exactly as the owner wrote it) -> offer.html poster -> draft post + preview with the usual buttons
// (✅ 7:30 PM, ⚡ now, ❌). Runs in scheme.yml (mode=poster). Env: TASK = the owner's text, WHO = Telegram name.
import fs from 'node:fs'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { askJson, db, say, tgPhoto, upload } from './lib.mjs'
import { finishCaption, previewButtons } from '../ops/media.mjs'

const task = (process.env.TASK ?? '').trim().slice(0, 1500)
const who = process.env.WHO ?? ''
try {
  if (!task) throw new Error('offer ka text khaali hai')
  const f = await askJson(`You turn a shop owner's offer message into a poster for MarginMart (by K.D. Foods), a wholesale distributor in Bhilai, India (drinks, water, milk drinks and more). The poster is shown to shopkeepers.
Owner's message (Hindi/Hinglish/English):
"""${task}"""
Rules:
- Keep EVERY number, price, quantity, product name and date exactly as the owner wrote. Never invent a price, discount, product or date.
- Write the poster text in simple Hindi (Devanagari). Product names and numbers may stay in English letters/digits (Sting, 7UP, ₹495, 50 peti).
- Never write "Durg" (say Bhilai only), never "cold drinks" as the only description, never snacks, never "PepsiCo distributor".
- "tag": 1-3 words in a red badge (e.g. "खास ऑफर", "धमाका ऑफर", "त्योहार ऑफर").
- "big": the hook, max 3-4 short words, large (e.g. "पेटी पर ₹20 कम!", "दिवाली धमाका!").
- "sub": one short line under it, max 7 words, or "".
- "lines": 2 to 5 short offer lines (each max 28 characters), the actual deals, one per line.
- "valid": the validity line (e.g. "सिर्फ़ 20 दिसंबर तक"), or "आज ही ऑर्डर करें" if the owner gave no date.
- "validSub": max 5 words, or "".
- "caption": an Instagram/Facebook caption in simple Hinglish (Hindi in English letters), 3-5 short lines, first line a hook, using only the owner's facts, addressed to "dukandar bhai". No hashtags, no phone number.
Return ONLY JSON: {"tag":"","big":"","sub":"","lines":[],"valid":"","validSub":"","caption":""}`)
  const clean = (s, n) => String(s ?? '').replace(/Durg[–-]?\s*/gi, '').replace(/\s+/g, ' ').trim().slice(0, n)
  const lines = (Array.isArray(f.lines) ? f.lines : []).map((l) => clean(l, 40)).filter(Boolean).slice(0, 5)
  if (!clean(f.big, 60) || !lines.length) throw new Error('offer samajh nahi aaya (headline ya lines nahi bani). Dobara likho: product, rate/offer, kab tak.')
  const poster = { tag: clean(f.tag, 20), big: clean(f.big, 40), sub: clean(f.sub, 60), lines, valid: clean(f.valid, 40), validSub: clean(f.validSub, 40), phone: '96300 12636' }
  fs.writeFileSync('offer.json', JSON.stringify(poster))
  execFileSync('node', ['scripts/poster/render.mjs', 'offer.json', 'offer.jpg', 'offer'], { stdio: 'inherit' })

  const id = crypto.randomUUID()
  const url = await upload(`posters/offer-${id}.jpg`, 'offer.jpg')
  const caption = finishCaption(String(f.caption ?? '').trim() || `Dukandar bhai, MarginMart ka naya offer! ${poster.big}\n${lines.join('\n')}`)
  await db('social_post', { method: 'POST', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ id, kind: 'offer', source_id: id, media_type: 'image', image_url: url, caption, status: 'draft', made_by: who || null }) })
  const msg = await tgPhoto('offer.jpg', `🖼 ${who ? who + ' ka' : 'Aapka'} offer poster taiyaar.\n\n${caption}\n\n✏️ Caption badalna ho to is message ka reply karke naya likho. Poster badalna ho to /poster ke saath text dobara bhejo.`, previewButtons(id))
  await db('ops_log?on_conflict=job,key', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ job: 'preview', key: id, detail: { message_id: msg.message_id } }) })
  console.log('offer poster previewed', id)
} catch (e) {
  console.error(e)
  await say(`⚠️ Poster nahi ban paya: ${String(e.message).slice(0, 300)}`).catch(() => {})
  process.exit(1)
}
