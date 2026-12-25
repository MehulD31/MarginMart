// GSTIN lookup (owner, 25 Dec 2026: "while making a GST bill, fetch the buyer's actual details through the GST number").
// A licensed lookup service (gstinapi.in, GET /v1/gstin/<GSTIN>, x-api-key) returns the legal name, trade name, status and address of a GSTIN.
// This file only turns that answer into what the GST bill form needs; it does no network call, so it is unit-tested (gstinLookup.test.ts).
// Plain JS so the Vercel function api/gstin-lookup.js and the browser both import it.

const text = (v, max = 300) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

/** 'active' | 'cancelled' | 'suspended' | 'other': what the GST status word means for making a bill. */
export function statusKind(status) {
  const s = String(status ?? '').trim().toLowerCase()
  if (!s) return 'other'
  if (s === 'active') return 'active'
  if (/cancel/.test(s)) return 'cancelled'
  if (/suspend/.test(s)) return 'suspended'
  return 'other'
}

/** "No.4, North Avenue, Chennai" + pincode "600015" -> "No.4, North Avenue, Chennai, 600015" (pincode not repeated when already in the address). */
export function addressLine(address, pincode) {
  const a = text(address), p = text(pincode, 6)
  if (!a) return p
  return p && !a.includes(p) ? `${a}, ${p}` : a
}

/**
 * The service's JSON -> { gstin, legalName, tradeName, name, status, kind, active, taxpayerType, registeredOn, cancelledOn, address, pincode, stateCode, blocked }.
 * `name` is the buyer on the bill: the LEGAL name (a GST invoice names the registered person), else the trade name; the form can switch to the trade name. null = nothing usable.
 */
export function parseLookup(json) {
  const d = json?.data ?? json
  if (!d || typeof d !== 'object') return null
  const legalName = text(d.legal_name ?? d.legalName ?? d.lgnm, 120), tradeName = text(d.trade_name ?? d.tradeName ?? d.tradeNam, 120)
  if (!legalName && !tradeName) return null
  const status = text(d.status ?? d.sts, 40), kind = statusKind(status)
  return {
    gstin: text(d.gstin, 15).toUpperCase(),
    legalName, tradeName, name: legalName || tradeName,
    status, kind, active: kind === 'active',
    taxpayerType: text(d.taxpayer_type ?? d.dty, 40),
    registeredOn: text(d.registration_date, 10) || null, cancelledOn: text(d.cancellation_date, 10) || null,
    address: addressLine(d.address, d.pincode), pincode: text(d.pincode, 6),
    stateCode: text(d.state_code, 2),
    blocked: /^b/i.test(text(d.block_status, 20)),
  }
}

/** How old a cached answer may be before it is looked up again (days): a shop's name and address rarely change, a cancellation matters more. */
export const CACHE_DAYS = 30
export const isFresh = (fetchedAt, now = Date.now()) => !!fetchedAt && now - new Date(fetchedAt).getTime() < CACHE_DAYS * 864e5
