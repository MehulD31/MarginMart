// pdf.js (even its "legacy" build) calls Promise.withResolvers, which older browsers do not have (Chrome before 119: the manager's laptop,
// 22 Dec 2026, "Promise.withResolvers is not a function"). Every other new feature pdf.js needs is polyfilled inside its legacy build.
// Imported first by scanFile.ts (page) and pdfWorker.ts (the PDF worker), so it runs before pdf.js in both places.
type WithResolvers = <T>() => { promise: Promise<T>; resolve: (v: T | PromiseLike<T>) => void; reject: (e?: unknown) => void }
const P = Promise as unknown as { withResolvers?: WithResolvers }
if (typeof P.withResolvers !== 'function') {
  P.withResolvers = <T,>() => {
    let resolve!: (v: T | PromiseLike<T>) => void
    let reject!: (e?: unknown) => void
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
  }
}
export {}
