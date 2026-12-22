// Telegram summary of one saved parchi scan (Hinglish, like the other reports). Pure: the server (api/scan-parchi.js) gives it the saved rows.
const rs = (paise) => '₹' + (Number(paise ?? 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })
const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const name = (s) => String(s.shop_roman || s.shop_text || '?').trim() || '?'
const more = (n, shown) => (n > shown ? `\n  ...aur ${n - shown}` : '')

/** batch: scan_batch row; slips: scan_slip rows. Lists show at most 8 each. */
export function scanSummaryText(batch, slips) {
  const L = [`📄 Parchi scan, ${batch.vehicle ? `${batch.vehicle}, ` : ''}${day(batch.day)}`]
  L.push(`${batch.slips} parchi (${batch.pages} page), kul ${rs(batch.total_paise)}${batch.edited ? `, manager ne ${batch.edited} jagah sudhaar kiya` : ''}`)
  const differ = slips.filter((s) => s.status === 'amount'), missing = slips.filter((s) => s.status === 'missing'), unread = slips.filter((s) => s.status === 'unread')
  const extra = Array.isArray(batch.extra_bills) ? batch.extra_bills : []
  if (Number(batch.cash_paise) || Number(batch.online_paise) || Number(batch.credit_paise) || Number(batch.cheque_paise)) {
    L.push('', `💵 Cash: ${rs(batch.cash_paise)}`, `📱 Online: ${rs(batch.online_paise)}`)
    if (Number(batch.cheque_paise)) L.push(`🏦 Cheque: ${rs(batch.cheque_paise)}`)
    L.push(`🧾 Baki (udhar): ${rs(batch.credit_paise)}`)
  }
  // Save scan = enter the day (22 Dec 2026): what Save did with each parchi
  const by = (o) => slips.filter((s) => s.outcome === o)
  const made = by('made'), corrected = by('corrected'), matched = by('matched')
  if (made.length || corrected.length || matched.length) {
    L.push('')
    if (matched.length) L.push(`✅ ${matched.length} parchi app ke bill se mile`)
    if (corrected.length) L.push(`✏️ ${corrected.length} parchi app ke bill se theek kiye (app ki rakam sahi maani)`)
    if (made.length) L.push(`🆕 ${made.length} naye bill bane, kul ${rs(made.reduce((a, s) => a + Number(s.total_paise ?? 0), 0))}`)
  } else if (batch.matched) L.push('', `✅ ${batch.matched} parchi app ke bill se mile`)
  if (batch.trip_note) L.push(`🚚 ${batch.trip_note}`)
  if (differ.length) {
    L.push('', `⚠️ Rakam alag (${differ.length}):`)
    for (const s of differ.slice(0, 8)) L.push(`• ${name(s)}: parchi ${rs(s.total_paise)}, app ${s.bill_number ?? ''} ${rs(s.bill_total_paise)}`)
    if (differ.length > 8) L.push(more(differ.length, 8).trim())
  }
  if (missing.length) {
    L.push('', `❌ App me bill nahi (${missing.length}):`)
    for (const s of missing.slice(0, 8)) L.push(`• ${name(s)}: ${rs(s.total_paise)}${s.bill_no ? ` (parchi ${s.bill_no})` : ''}`)
    if (missing.length > 8) L.push(more(missing.length, 8).trim())
  }
  if (extra.length) {
    L.push('', `📋 App me bill hai, parchi nahi (${extra.length}):`)
    for (const b of extra.slice(0, 8)) L.push(`• ${b.number ?? ''} ${b.shop ?? '?'}: ${rs(b.total_paise)}`)
    if (extra.length > 8) L.push(more(extra.length, 8).trim())
  }
  if (unread.length) L.push('', `❓ ${unread.length} parchi ka total padha nahi gaya`)
  if (!differ.length && !missing.length && !extra.length && !unread.length) L.push('', 'Sab parchi app ke bills se mil gaye 👍')
  return L.join('\n')
}
