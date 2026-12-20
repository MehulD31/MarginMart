import { describe, expect, it } from 'vitest'
import { chequeNoOf, linesFromRows, looksLikeCheque, parseAmount, parseCsv, parseDate, suggestShop } from './bankStatement'

describe('dates and amounts', () => {
  it('reads the usual statement dates', () => {
    expect(parseDate('13/12/2026')).toBe('2026-12-13')
    expect(parseDate('13-12-26')).toBe('2026-12-13')
    expect(parseDate('13 Dec 2026')).toBe('2026-12-13')
    expect(parseDate('03-Dec-2026')).toBe('2026-12-03')
    expect(parseDate('2026-12-13')).toBe('2026-12-13')
    expect(parseDate(new Date(Date.UTC(2026, 11, 13)))).toBe('2026-12-13')
    expect(parseDate('Opening balance')).toBeNull()
    expect(parseDate('')).toBeNull()
  })
  it('reads amounts with commas, Cr and rupee signs', () => {
    expect(parseAmount('1,23,456.50')).toBe(12345650)
    expect(parseAmount('5,000.00 Cr')).toBe(500000)
    expect(parseAmount(1234.5)).toBe(123450)
    expect(parseAmount('')).toBe(0)
    expect(parseAmount('abc')).toBe(0)
  })
  it('splits CSV with quotes and commas', () => {
    expect(parseCsv('a,"b,c",d\r\n1,"he said ""hi""",3\n')).toEqual([['a', 'b,c', 'd'], ['1', 'he said "hi"', '3']])
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']])
  })
})

describe('cheque numbers', () => {
  it('finds a cheque number in the narration or the reference', () => {
    expect(chequeNoOf('CHQ DEP 123456 SAO KIRANA', '')).toBe('123456')
    expect(chequeNoOf('CLG CHQ NO. 000987', '')).toBe('000987')
    expect(chequeNoOf('CHQ DEP - SAO KIRANA', '0000000123456')).toBe('123456')
    expect(chequeNoOf('NEFT SAO KIRANA', '123456')).toBeNull()
    expect(chequeNoOf('CHQ DEP SAO KIRANA', '')).toBeNull()
    expect(chequeNoOf('CHQ 000000', '')).toBeNull()
  })
  it('knows a cheque credit from the words', () => {
    expect(looksLikeCheque('CLG/SAO KIRANA')).toBe(true)
    expect(looksLikeCheque('BY CHEQUE 123456')).toBe(true)
    expect(looksLikeCheque('UPI/123/SAO')).toBe(false)
  })
})

describe('statement rows', () => {
  const hdfc = [
    ['HDFC BANK', '', '', '', '', '', ''],
    ['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'],
    ['10/12/26', 'CHQ DEP - 123456 - SAO KIRANA BHILAI', '0000000123456', '10/12/26', '', '5,000.00', '10,000.00'],
    ['10/12/26', 'UPI-RAHUL-123@ybl', '0000123', '10/12/26', '', '700.00', '10,700.00'],
    ['11/12/26', 'NEFT PEPSI', '5555', '11/12/26', '2,000.00', '', '8,700.00'],
    ['11/12/26', 'CLG SAO KIRANA', '', '11/12/26', '', '5,000.00', '13,700.00'],
    ['11/12/26', 'CLG SAO KIRANA', '', '11/12/26', '', '5,000.00', '13,700.00'],
  ]
  it('keeps credits only, with cheque numbers, and tells two identical lines apart', () => {
    const { lines, found } = linesFromRows(hdfc)
    expect(found).toBe(true)
    expect(lines.map((l) => [l.date, l.creditPaise, l.chequeNo])).toEqual([
      ['2026-12-10', 500000, '123456'], ['2026-12-10', 70000, null], ['2026-12-11', 500000, null], ['2026-12-11', 500000, null]])
    expect(new Set(lines.map((l) => l.key)).size).toBe(4)
  })
  it('gives the same keys when the same rows are read again (overlapping uploads)', () => {
    expect(linesFromRows(hdfc).lines.map((l) => l.key)).toEqual(linesFromRows(hdfc).lines.map((l) => l.key))
  })
  it('reads an Amount + Dr/Cr layout', () => {
    const rows = [['Txn Date', 'Description', 'Ref No./Cheque No.', 'Amount', 'Dr/Cr', 'Balance'],
      ['12 Dec 2026', 'BY CLEARING', '654321', '1,500.00', 'CR', '9,000'], ['12 Dec 2026', 'TO TRANSFER', '', '500.00', 'DR', '8,500']]
    const { lines } = linesFromRows(rows)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ date: '2026-12-12', creditPaise: 150000, chequeNo: '654321' })
  })
  it('says when it cannot find the columns', () => {
    expect(linesFromRows([['a', 'b'], ['1', '2']]).found).toBe(false)
  })
})

describe('matching a credit to a shop', () => {
  const shops = [{ id: 's1', name: 'Sao Kirana', owner_name: 'Ramesh Sao' }, { id: 's2', name: 'Rainbow Bar', owner_name: null }, { id: 's3', name: 'Maa Bamleshwari Kirana', owner_name: 'Ramesh Patel' }]
  const due = new Map([['s1', 500000], ['s2', 900000], ['s3', 258800]])
  it('pre-selects only when sure', () => {
    expect(suggestShop('CHQ DEP SAO KIRANA', 500000, shops, due)).toMatchObject({ shopId: 's1', confident: true })
    expect(suggestShop('CHQ DEP SAO KIRANA', 123, shops, due)).toMatchObject({ shopId: 's1', confident: false })
    expect(suggestShop('CHQ DEP MAA BAMLESHWARI', 1, shops, due)).toMatchObject({ shopId: 's3', confident: true })
    expect(suggestShop('CHQ DEP BAMLESHWARI', 1, shops, due)).toMatchObject({ shopId: 's3', confident: false })
  })
  it('does not guess from generic words', () => {
    expect(suggestShop('CHQ DEP KIRANA STORE', 1, shops, due)).toBeNull()
  })
  it('offers a hint when only the due matches', () => {
    expect(suggestShop('CLG 000111', 900000, shops, due)).toMatchObject({ shopId: 's2', confident: false })
  })
  it('refuses to choose between look-alikes', () => {
    expect(suggestShop('CHQ RAMESH', 1, shops, due)).toMatchObject({ confident: false })
  })
})
