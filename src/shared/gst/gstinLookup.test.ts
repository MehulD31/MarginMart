import { describe, expect, it } from 'vitest'
import { addressLine, isFresh, parseLookup, statusKind } from './gstinLookup.js'

// the sample answer from the service's own documentation
const SAMPLE = { success: true, gstin: '33AAACC1206D1ZN', credits_remaining: 9, data: {
  gstin: '33AAACC1206D1ZN', legal_name: 'CENTRAL WAREHOUSING CORPORATION', trade_name: 'CENTRAL WAREHOUSING CORPORATION', status: 'Active', taxpayer_type: 'Regular',
  registration_date: '2017-07-01', cancellation_date: null, state_code: '33', address: 'No.4, North Avenue, Saidapet, Chennai', pincode: '600015', block_status: 'Unblocked' } }

describe('GSTIN lookup answer', () => {
  it('reads the documented sample', () => {
    expect(parseLookup(SAMPLE)).toMatchObject({ gstin: '33AAACC1206D1ZN', name: 'CENTRAL WAREHOUSING CORPORATION', active: true, kind: 'active', taxpayerType: 'Regular',
      address: 'No.4, North Avenue, Saidapet, Chennai, 600015', stateCode: '33', blocked: false, registeredOn: '2017-07-01', cancelledOn: null })
  })
  it('names the buyer by the legal name, falling back to the trade name', () => {
    const a = parseLookup({ data: { legal_name: 'RAMESH KUMAR SAHU', trade_name: 'SAHU DAILY NEEDS', status: 'Active' } })
    expect(a?.name).toBe('RAMESH KUMAR SAHU'); expect(a?.tradeName).toBe('SAHU DAILY NEEDS')
    expect(parseLookup({ data: { legal_name: '', trade_name: 'SAHU DAILY NEEDS', status: 'Active' } })?.name).toBe('SAHU DAILY NEEDS')
  })
  it('a cancelled or blocked registration is flagged, not hidden', () => {
    const c = parseLookup({ data: { legal_name: 'X TRADERS', status: 'Cancelled', cancellation_date: '2025-03-31', block_status: 'B' } })
    expect(c).toMatchObject({ kind: 'cancelled', active: false, cancelledOn: '2025-03-31', blocked: true })
    expect(statusKind('Suspended')).toBe('suspended'); expect(statusKind('')).toBe('other'); expect(statusKind('Active ')).toBe('active')
  })
  it('an answer with no name is not usable', () => {
    expect(parseLookup({ data: { status: 'Active' } })).toBeNull(); expect(parseLookup(null)).toBeNull(); expect(parseLookup('x')).toBeNull()
  })
  it('puts the pincode on the address once', () => {
    expect(addressLine('Shop 4, Camp 1, Bhilai 490023', '490023')).toBe('Shop 4, Camp 1, Bhilai 490023')
    expect(addressLine('', '490023')).toBe('490023'); expect(addressLine('Camp 1', null)).toBe('Camp 1')
  })
  it('a cached answer is fresh for 30 days', () => {
    const now = Date.parse('2026-12-25T00:00:00Z')
    expect(isFresh('2026-12-01T00:00:00Z', now)).toBe(true); expect(isFresh('2026-11-01T00:00:00Z', now)).toBe(false); expect(isFresh(null, now)).toBe(false)
  })
})
