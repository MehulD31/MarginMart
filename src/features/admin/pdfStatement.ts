// Bank statement PDF to table rows (owner, 20 Dec 2026, ICICI current account statement). Pure: the caller passes the pdf.js module,
// so the same code runs in the browser (BankPage) and in node (pdfStatement.test.ts, on a fake statement made the same way).
// A statement PDF has no table, only text pieces with positions. The header row (Date, Description, Withdrawal, Deposit...) gives the
// column edges; every record starts at its serial number (S.no); a long description wraps inside its cell, so the pieces of one cell are
// joined back, adding a space only where the line broke at a space (a line that stops short of the right edge), not mid-word.

export interface PdfItem { str: string; x: number; y: number; w: number; h: number }
export interface PdfLib {
  getDocument(src: { data: Uint8Array }): { promise: Promise<{ numPages: number; getPage(n: number): Promise<{ getTextContent(): Promise<{ items: unknown[] }> }> }> }
}

type Col = 'left' | 'date' | 'chq' | 'desc' | 'wd' | 'dep' | 'bal'
const HEADER: [Col, RegExp][] = [
  ['date', /^(transaction |txn |value |posting )?date$/i], ['chq', /^(cheque|chq)\b/i], ['desc', /^(description|narration|particulars|remarks)$/i],
  ['wd', /^(withdrawal|debit)\b/i], ['dep', /^(deposit|credit)\b/i], ['bal', /^(available )?(closing )?balance$/i],
]
const FOOTER = /^(generated on|page \d+ of \d+)/i
const DATE_START = /^\d{1,2}[-/. ][A-Za-z0-9]{2,9}/

/** Items of every page to rows: [S.no, Date, Cheque No, Description, Withdrawal, Deposit, Balance], header row first. Empty when no table is found. */
export function rowsFromPdfItems(pages: PdfItem[][]): string[][] {
  let edges: Partial<Record<Col, number>> | null = null
  let serial = false
  const records: { y: number; cells: Record<Col, PdfItem[]>; no: string }[] = []

  for (const raw of pages) {
    const footer = raw.find((i) => /^page \d+ of \d+/i.test(i.str.trim()))
    const items = raw.filter((i) => i.str.trim() !== '' && !FOOTER.test(i.str.trim()) && !(footer && i.y <= footer.y + 4))
    let top = Infinity
    if (!edges) {
      const found: Partial<Record<Col, PdfItem>> = {}
      for (const i of [...items].sort((a, b) => b.y - a.y)) for (const [c, re] of HEADER) if (!found[c] && re.test(i.str.trim())) found[c] = i
      if (!found.date || !found.desc || !(found.dep || found.wd)) continue
      edges = {}; for (const [c, i] of Object.entries(found) as [Col, PdfItem][]) edges[c] = i.x
      serial = items.some((i) => /^s\.?\s?no\.?$/i.test(i.str.trim()))
      top = Math.min(...Object.values(found).map((i) => i.y)) - 1
    }
    const e = edges!
    const order = (Object.entries(e) as [Col, number][]).sort((a, b) => a[1] - b[1])
    const colOf = (x: number): Col => { let c: Col = 'left'; for (const [k, ex] of order) if (x + 4 >= ex) c = k; return c }
    const body = items.filter((i) => i.y < top).sort((a, b) => b.y - a.y || a.x - b.x)
    const starts = body.filter((i) => { const c = colOf(i.x); const s = i.str.trim(); return serial ? c === 'left' && /^\d{1,5}$/.test(s) : c === 'date' && DATE_START.test(s) })
    const pageRecs = starts.map((s) => ({ y: s.y, no: s.str.trim(), cells: { left: [], date: [], chq: [], desc: [], wd: [], dep: [], bal: [] } as Record<Col, PdfItem[]> }))
    for (const i of body) {
      const rec = pageRecs.filter((r) => r.y >= i.y - 2).pop()
      if (rec) rec.cells[colOf(i.x)].push(i)
    }
    records.push(...pageRecs)
  }
  if (!edges) return []

  const maxRight = Math.max(...records.flatMap((r) => r.cells.desc.map((i) => i.x + i.w)), 0)
  const cell = (items: PdfItem[], wrap: boolean) => {
    const lines: PdfItem[][] = []
    for (const i of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
      const l = lines[lines.length - 1]
      if (l && Math.abs(l[0].y - i.y) < 2) l.push(i); else lines.push([i])
    }
    let out = ''
    lines.forEach((l, n) => {
      const text = l.map((i) => i.str).join('')
      if (n > 0 && wrap) {
        // A cell wraps at a space or in the middle of a long word, and the PDF does not say which. Numbers, slashes and dates are never
        // split by a space, so those join as they are; a line that ran to the right edge also joins; anything else gets a space.
        const prev = lines[n - 1], last = prev[prev.length - 1]
        const tokenChar = /[\d/.-]/
        const joined = tokenChar.test(out.slice(-1)) && tokenChar.test(text.charAt(0)) && !out.endsWith('-')
        const full = maxRight - (last.x + last.w) < 0.35 * Math.max(last.h, 6)
        out += joined || full ? '' : ' '
      }
      out += text
    })
    return out.replace(/\s+/g, ' ').trim()
  }
  return [['S.no', 'Date', 'Cheque No', 'Description', 'Withdrawal', 'Deposit', 'Balance'],
    ...records.map((r) => [r.no, cell(r.cells.date, false), cell(r.cells.chq, true), cell(r.cells.desc, true), cell(r.cells.wd, false), cell(r.cells.dep, false), cell(r.cells.bal, false)])]
}

/** A statement PDF to rows. `lib` is the pdfjs-dist module. */
export async function pdfToRows(data: ArrayBuffer, lib: PdfLib): Promise<string[][]> {
  const doc = await lib.getDocument({ data: new Uint8Array(data) }).promise
  const pages: PdfItem[][] = []
  for (let n = 1; n <= doc.numPages; n++) {
    const tc = await (await doc.getPage(n)).getTextContent()
    pages.push((tc.items as { str?: string; transform?: number[]; width?: number; height?: number }[])
      .filter((i) => typeof i.str === 'string' && i.transform)
      .map((i) => ({ str: i.str!, x: i.transform![4], y: i.transform![5], w: i.width ?? 0, h: i.height || Math.abs(i.transform![3]) })))
  }
  return rowsFromPdfItems(pages)
}
