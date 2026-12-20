import { describe, expect, it } from 'vitest'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import sample from './fixtures/icici-sample.pdf?inline'
import { linesFromRows } from './bankStatement'
import { pdfToRows } from './pdfStatement'

// fixtures/icici-sample.pdf: a made-up statement laid out like the ICICI current account PDF (header on page 1 only, descriptions wrapping
// inside narrow cells, an S.no column), 30 rows over several pages. No real names or numbers.
const data = () => Uint8Array.from(atob(sample.split(',')[1]), (c) => c.charCodeAt(0)).buffer as ArrayBuffer

describe('statement PDF', () => {
  it('rebuilds the table from the text pieces', async () => {
    const rows = await pdfToRows(data(), pdfjs as never)
    expect(rows[0]).toEqual(['S.no', 'Date', 'Cheque No', 'Description', 'Withdrawal', 'Deposit', 'Balance'])
    expect(rows.length).toBe(31)
    expect(rows[2].slice(1)).toEqual(['01-Dec-2026', '', 'CLG/SAMPLE SUPER BAZAR/079327/CAB/30.11.2026', '', '2384.00', '12384.00'])
    expect(rows[5][3]).toBe('CAM/18151 HRY/CASH DEP- Other/09-12-26/9877')
  })
  it('gives the cheque credits, the returned cheque left out', async () => {
    const r = linesFromRows(await pdfToRows(data(), pdfjs as never))
    const clg = r.lines.filter((l) => l.chequeNo)
    expect(clg.map((l) => [l.chequeNo, l.creditPaise])).toEqual(
      Array.from({ length: 3 }, () => [['079327', 238400], ['003295', 221200], ['652665', 864000], ['002916', 316200]]).flat())
    expect(r.bounced).toHaveLength(3)
    expect(r.lines.some((l) => l.chequeNo === '000408')).toBe(false)
    expect(new Set(r.lines.map((l) => l.key)).size).toBe(r.lines.length)
  })
})
