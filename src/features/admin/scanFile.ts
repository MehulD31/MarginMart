// Browser side of "Scan parchis": a PDF or photos in, small JPEG pages out (a phone scan is 15 MB; the AI needs about 300 KB a page).
// The page images are sent to the server one at a time; nothing leaves the browser until the manager picks a file.

const LONG_EDGE = 1800
const QUALITY = 0.82

export async function sha256(buf: ArrayBuffer) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function toJpeg(src: CanvasImageSource, w: number, h: number): string {
  const k = Math.min(1, LONG_EDGE / Math.max(w, h))
  const c = document.createElement('canvas')
  c.width = Math.round(w * k); c.height = Math.round(h * k)
  const g = c.getContext('2d')!
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height)
  g.drawImage(src, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', QUALITY)
}

let worker: Worker | undefined
/** Every page of the chosen files as a JPEG data URL, in order. PDFs are drawn page by page; photos are shrunk. `onPage` reports progress. */
export async function filesToPages(files: File[], onPage: (n: number) => void): Promise<string[]> {
  const out: string[] = []
  for (const f of files) {
    if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
      await import('./pdfPolyfill')   // before pdf.js loads: older browsers lack Promise.withResolvers
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
      // our own worker (polyfill + pdf.js worker); one per page load, reused for every PDF
      worker ??= new Worker(new URL('./pdfWorker.ts', import.meta.url), { type: 'module' })
      pdfjs.GlobalWorkerOptions.workerPort = worker
      const doc = await pdfjs.getDocument({ data: new Uint8Array(await f.arrayBuffer()) }).promise
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n)
        const v1 = page.getViewport({ scale: 1 })
        const v = page.getViewport({ scale: LONG_EDGE / Math.max(v1.width, v1.height) })
        const c = document.createElement('canvas')
        c.width = Math.round(v.width); c.height = Math.round(v.height)
        await page.render({ canvas: c, canvasContext: c.getContext('2d')!, viewport: v }).promise
        out.push(toJpeg(c, c.width, c.height)); onPage(out.length)
        page.cleanup()
      }
    } else if (f.type.startsWith('image/')) {
      const bmp = await createImageBitmap(f)
      out.push(toJpeg(bmp, bmp.width, bmp.height)); onPage(out.length); bmp.close()
    } else throw new Error(`${f.name}: only PDF or photos can be read.`)
  }
  return out
}
