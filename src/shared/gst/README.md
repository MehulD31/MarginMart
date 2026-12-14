# Vendored GST engine

Copied unchanged from [ksismad/gst2.0](https://github.com/ksismad/gst2.0) (MIT, see LICENSE), commit
`4a9e511a7c8234cc8104593ab26fb5bcf58c6457` (9 Dec 2026), folder `src/domain/`:
`gstin.js`, `money.js`, `states.js`, `place-of-supply.js`, `tax-engine.js`.

`rates.js` is ours: a two-line replacement for the original (which reads an HSN file with `node:fs`), with the
40% slab from GST 2.0. `index.d.ts` gives TypeScript the shapes we use.

Used by `src/features/admin/gstBill.ts` (KD Foods tax invoice). Do not edit the copied files; to update, copy again.
