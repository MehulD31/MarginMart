// Load a truck with loose pieces, not only full cases (owner, 2 Dec 2026). Hidden QA item and a QA van only; cleaned up at the end.
import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
const env = Object.fromEntries(readFileSync('.env.local', 'utf8').split(/\r?\n/).filter((l) => l.includes('='))
  .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^"|"$/g, '')]))
const U = env.VITE_SUPABASE_URL, A = env.VITE_SUPABASE_ANON_KEY
const H = (t?: string) => ({ apikey: A, Authorization: `Bearer ${t ?? A}`, 'Content-Type': 'application/json', Prefer: 'return=representation' })
let tok = ''
async function token() { if (!tok) tok = (await (await fetch(`${U}/functions/v1/pin-login`, { method: 'POST', headers: H(), body: JSON.stringify({ phone: '8871565551', pin: '1234' }) })).json()).access_token; return tok }
async function rest(path: string, init: RequestInit = {}) { const r = await fetch(`${U}/rest/v1/${path}`, { ...init, headers: H(await token()) }); return r.json().catch(() => null) }
async function rpc(fn: string, args: unknown) {
  const r = await fetch(`${U}/rest/v1/rpc/${fn}`, { method: 'POST', headers: H(await token()), body: JSON.stringify(args) })
  const j = await r.json().catch(() => null)
  if (!r.ok) throw new Error(`${fn}: ${JSON.stringify(j)}`)
  return j
}
async function rpcErr(fn: string, args: unknown) {
  const r = await fetch(`${U}/rest/v1/rpc/${fn}`, { method: 'POST', headers: H(await token()), body: JSON.stringify(args) })
  return r.ok ? null : String((await r.json().catch(() => ({})))?.message ?? r.status)
}
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
type Item = { variant_id: string; loaded: number; left: number; godown: number }
const item = async (plan: string, v: string) => ((await rpc('trip_detail', { p_plan: plan })) as { items: Item[] }).items.find((x) => x.variant_id === v)!
const onHand = async (v: string) => Number((await rest(`stock?select=on_hand&variant_id=eq.${v}`))[0]?.on_hand ?? 0)
async function login(page: Page) {
  await page.addInitScript(() => localStorage.setItem('lang', 'en'))
  await page.goto('/login')
  await page.getByLabel('Mobile number').fill('8871565551')
  await page.getByLabel('4-digit PIN').fill('1234')
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 })
}

test.afterAll(async () => { await rpc('qa_cleanup', {}) })

test('Truck: load cases with loose pieces, top up with pieces, unload', async ({ page }) => {
  test.setTimeout(150_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const van = (await rest('vehicle', { method: 'POST', body: JSON.stringify({ name: `QA Van ${String(Date.now()).slice(-5)}`, capacity_cases: 20 }) }))[0]
  const route = (await rest('route?select=id&name=eq.Direct%20sales'))[0].id
  const fx = await rpc('qa_fixture', {}) as { pack_id: string; variant_id: string }   // QA Test Drink: 24 pieces a case
  await rest(`pack?id=eq.${fx.pack_id}`, { method: 'PATCH', body: JSON.stringify({ active: true }) })
  const shop = (await rest('shop', { method: 'POST', body: JSON.stringify({ name: `QA Pieces Load Shop ${Date.now() % 1e5}`, route_id: route, locality: 'Supela', phone: '9' + String(Date.now()).slice(-9) }) }))[0]
  await rpc('adjust_stock', { p_variant_id: fx.variant_id, p_mode: 'count', p_qty: 10, p_reason: 'QA load pieces test' })
  const plan: string = await rpc('trip_open', { p_vehicle: van.id, p_date: TODAY })

  // the database refuses a piece count that is not whole pieces (1.3 of 24 = 7.2 cans)
  expect(await rpcErr('trip_load', { p_plan: plan, p_driver: null, p_lines: [{ variant_id: fx.variant_id, qty: 1.3 }] })).toContain('INVALID_INPUT')

  // 1. load on screen: 2 cases + 6 pieces = 2.25
  await login(page)
  await page.goto(`/admin/loading?trip=${plan}&step=load`)
  const row = page.getByTestId('load-row').filter({ hasText: 'QA Test Drink' })
  await row.getByRole('button', { name: /^Add/ }).click()
  await row.getByRole('button', { name: /^One more/ }).click()
  await row.getByTestId('load-pcs').locator('input').fill('6')
  await expect(page.getByTestId('load-bar')).toContainText('2.25 cases')
  await page.getByRole('button', { name: /^Load / }).click()
  await expect(page.getByText(/2\.25 cases left the godown/)).toBeVisible({ timeout: 20_000 })
  expect((await item(plan, fx.variant_id)).loaded).toBe(2.25)
  expect(await onHand(fx.variant_id)).toBe(7.75)

  // 2. sell 1 case + 12 pieces from the truck, then top up 3 pieces on screen
  await rpc('counter_sale_save_into', { p_id: null, p_action: randomUUID(), p_shop: shop.id, p_mode: 'cash', p_lines: [{ variant_id: fx.variant_id, qty: 1.5, price_paise: 10000 }], p_account: null, p_discount: 0, p_plan: plan })
  await page.goto(`/admin/loading?trip=${plan}&step=load`)
  await expect(page.getByText('2 cases 6 pcs').first()).toBeVisible()   // the loaded list shows cases with pieces
  await page.getByTestId('top-up').click()
  const row2 = page.getByTestId('load-row').filter({ hasText: 'QA Test Drink' })
  await expect(row2).toContainText('sold 1.5')
  await row2.getByTestId('load-pcs').locator('input').fill('9')
  await page.getByRole('button', { name: 'Save new load' }).click()
  await expect(page.getByText(/updated: 2\.38 cases/)).toBeVisible({ timeout: 20_000 })
  const it = await item(plan, fx.variant_id)
  expect(it.loaded).toBe(2.375)
  expect(it.left).toBe(0.875)
  expect(await onHand(fx.variant_id)).toBe(7.625)

  // below what is sold is refused by the database
  expect(await rpcErr('trip_load_change', { p_plan: plan, p_lines: [{ variant_id: fx.variant_id, qty: 1.25 }] })).toContain('BELOW_SOLD')

  // 3. unload what is left (21 pieces) into the godown: stock back to 10 - 1.5 sold
  await rpc('trip_unload', { p_plan: plan, p_returned: [{ variant_id: fx.variant_id, qty: 0.875 }], p_keep: false })
  expect((await item(plan, fx.variant_id)).left).toBe(0)
  expect(await onHand(fx.variant_id)).toBe(8.5)
  expect(errors).toEqual([])
})
