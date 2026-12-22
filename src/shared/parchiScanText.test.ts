import { describe, expect, it } from 'vitest'
import { scanSummaryText } from './parchiScanText.js'

const batch = { day: '2026-12-21', pages: 8, slips: 8, total_paise: 2326500, cash_paise: 1001800, online_paise: 453500, credit_paise: 1405000, matched: 5, edited: 2, extra_bills: [{ number: 'KD-00701', shop: 'Sao Kirana', total_paise: 500000 }] }
describe('Telegram summary of a scan', () => {
  it('says what matched, what differs, what is missing, what has no slip', () => {
    const t = scanSummaryText(batch, [
      { status: 'match', shop_roman: 'Om Juice', total_paise: 864000 },
      { status: 'amount', shop_roman: 'Dubey Pan', total_paise: 175500, bill_number: 'KD-00702', bill_total_paise: 157500 },
      { status: 'missing', shop_text: 'दुबे', total_paise: 53000, bill_no: '617' },
    ])
    expect(t).toContain('📄 Parchi scan, 21 Dec')
    expect(t).toContain('8 parchi (8 page), kul ₹23,265, manager ne 2 jagah sudhaar kiya')
    expect(t).toContain('💵 Cash: ₹10,018')
    expect(t).toContain('📱 Online: ₹4,535')
    expect(t).toContain('🧾 Baki (udhar): ₹14,050')
    expect(t).toContain('✅ 5 parchi app ke bill se mile')
    expect(t).toContain('• Dubey Pan: parchi ₹1,755, app KD-00702 ₹1,575')
    expect(t).toContain('• दुबे: ₹530 (parchi 617)')
    expect(t).toContain('• KD-00701 Sao Kirana: ₹5,000')
  })
  it('all clean gets one happy line', () => {
    const t = scanSummaryText({ ...batch, edited: 0, extra_bills: [] }, [{ status: 'match', shop_roman: 'a', total_paise: 1 }])
    expect(t).toContain('Sab parchi app ke bills se mil gaye')
    expect(t).not.toContain('sudhaar')
  })
  it('long lists are cut at 8', () => {
    const t = scanSummaryText({ ...batch, extra_bills: [] }, Array.from({ length: 11 }, (_, i) => ({ status: 'missing' as const, shop_roman: `S${i}`, total_paise: 100 })))
    expect(t).toContain('App me bill nahi (11)')
    expect(t).toContain('aur 3')
    expect(t).not.toContain('S9:')
  })
})
