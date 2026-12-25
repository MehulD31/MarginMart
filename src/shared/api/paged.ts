// No database import here, so it is unit-tested without keys (paged.test.ts); db.ts re-exports mustAll for the screens.
/**
 * EVERY row of a long list, page by page. The database answers at most 1000 rows per request, so a plain `select` of all shops silently lost the
 * rest of the alphabet (25 Dec 2026: 55 shops from "Verma Canteen" on never reached the shop pickers; "Walfare Bar" could not be selected, and the
 * cut moved earlier with every shop added). `page(from, to)` runs the query ending in `.range(from, to)`; its order must be unique (end it with .order('id')).
 */
export async function mustAll<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>, size = 1000): Promise<T[]> {
  const out: T[] = []
  for (let from = 0, n = 0; n < 100; from += size, n++) {
    const { data, error } = await page(from, from + size - 1)
    if (error) throw error
    const rows = (data ?? []) as T[]
    out.push(...rows)
    if (rows.length < size) break
  }
  return out
}