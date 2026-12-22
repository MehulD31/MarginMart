// The PDF worker for Scan parchis: our polyfill first, then pdf.js's own worker (imports run in this order).
import './pdfPolyfill'
import 'pdfjs-dist/legacy/build/pdf.worker.mjs'
