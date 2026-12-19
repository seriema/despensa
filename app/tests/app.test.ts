import { describe, expect, it } from 'vitest'
import { chooseProduct, parseSize } from '../src/domain/choose'
import type { Item, Product } from '../src/domain/types'
import { PRICES, PRODUCTS, buyOf, choiceFor, lineOf, migrate, type State } from '../src/state/store'
import { sharedPart, withLocalDevice } from '../src/sync/sync'
import { mergeRows } from '../src/sync/prices'
import { STRINGS } from '../src/i18n'
import { mergeOrders } from '../src/sync/history'
import { ORDERS } from '../src/data/orders'

const P = (v: number, sale?: number) => [{ date: '2026-12-19', list: v, sale, source: 'daily' as const }]
const prod = (id: number, name: string, extra: Partial<Product> = {}): Product =>
  ({ id, name, dept: '', sectionId: 1, available: true, discontinued: false, unit: 'UN', ...extra })
const need = (extra: Partial<Item>): Item => ({ id: 'n', name: 'Arroz 5kg', match: 'cheapest', productIds: [], deny: [], ...extra } as Item)

describe('pack sizes', () => {
  it.each([
    ['Arroz Tio João 5kg', { amount: 5, base: 'kg' }],
    ['Requeijão 200g', { amount: 0.2, base: 'kg' }],
    ['Leite 1l', { amount: 1, base: 'L' }],
    ['Detergente 500ml', { amount: 0.5, base: 'L' }],
    ['Papel Higiênico 30m 12un', { amount: 12, base: 'un' }],
    ['Esponja Multiuso Un', { amount: 1, base: 'un' }],
  ])('%s', (name, size) => expect(parseSize(name)).toEqual(size))
})

describe('choosing the product', () => {
  const products = { 1: prod(1, 'Arroz A 5kg', { brandId: 10 }), 2: prod(2, 'Arroz B 5kg', { brandId: 20 }), 3: prod(3, 'Arroz C 1kg'), 4: prod(4, 'Arroz D 5kg') }
  const prices = { 1: P(25), 2: P(24.9), 3: P(4), 4: P(22, 20) }
  it('picks the cheapest per kg, offer price counts', () => {
    expect(chooseProduct(need({ productIds: [1, 2, 4] }), products, prices, []).chosen?.product.id).toBe(4)
  })
  it('keeps last time’s brand unless another is ≥2 % cheaper', () => {
    expect(chooseProduct(need({ productIds: [1, 2] }), products, prices, [], 1).chosen?.product.id).toBe(1)
    expect(chooseProduct(need({ productIds: [1, 4] }), products, prices, [], 1).chosen?.product.id).toBe(4)
  })
  it('never swaps to a pack more than 2× / less than ½ the usual size', () => {
    expect(chooseProduct(need({ productIds: [1, 3] }), products, prices, [], 1).chosen?.product.id).toBe(1)
  })
  it('respects blocked products and brands', () => {
    expect(chooseProduct(need({ productIds: [1, 2, 4], deny: [4] }), products, prices, []).chosen?.product.id).toBe(2)
    expect(chooseProduct(need({ productIds: [1, 2] }), products, prices, [20]).chosen?.product.id).toBe(1)
  })
  it('exact needs only ever use their own product', () => {
    expect(chooseProduct(need({ match: 'exact', productIds: [1, 4] }), products, prices, []).chosen?.product.id).toBe(1)
  })
  it('backup: same product type, plain version, similar size (real Krill shelf names)', () => {
    const shelf: Record<number, Product> = {
      6908: prod(6908, 'Requeijão Cremoso Vigor 200g', { available: false, sectionId: 192 }),
      1: prod(1, 'Produto Cremoso Clara Milk Requeijão Bisnaga 250g', { sectionId: 192 }),
      2: prod(2, 'Requeijão Cremoso Tirolez Light 200g', { sectionId: 192 }),
      3: prod(3, 'Requeijão Cremoso Itambé Zero Lactose 400g', { sectionId: 192 }),
      4: prod(4, 'Requeijão Cremoso Catupiry Cheddar Bisnaga 250g', { sectionId: 192 }),
      5: prod(5, 'Requeijão Cremoso Tirolez 200g', { sectionId: 192 }),
      6: prod(6, 'Requeijão Cremoso Danone 200g', { sectionId: 192 }),
      7: prod(7, 'Requeijão Cremoso Vigor Light 200g', { sectionId: 192 }),
    }
    const pr = { 6908: P(9), 1: P(5), 2: P(7), 3: P(12), 4: P(8), 5: P(9.2), 6: P(8.9), 7: P(7.5) }
    const r = need({ name: 'Requeijão cremoso 200g', match: 'exact', productIds: [6908], sectionId: 192 })
    // "Vigor Light" shares the brand word but adds "light"; plain Tirolez/Danone have 1 extra word → cheapest of those
    expect(chooseProduct(r, shelf, pr, []).chosen?.product.name).toBe('Requeijão Cremoso Danone 200g')
    const g: Record<number, Product> = {
      10: prod(10, 'Granola Natural Life Ban/can.300g', { available: false, sectionId: 50 }),
      11: prod(11, 'Granola Natural Life Maça/mel Zero Açucar 250g', { sectionId: 50 }),
      12: prod(12, 'Granola Natural Life Tradicional 300g', { sectionId: 50 }),
    }
    const gp = { 10: P(15), 11: P(10), 12: P(16) }
    expect(chooseProduct(need({ name: 'Granola 300g', match: 'exact', productIds: [10], sectionId: 50 }), g, gp, []).chosen?.product.id).toBe(12)
  })

  it('out of stock → backup from the same shelf, closest name, similar size, not blocked', () => {
    const ps = {
      10: prod(10, 'Requeijão Cremoso Vigor 200g', { available: false, sectionId: 192 }),
      11: prod(11, 'Requeijão Cremoso Itambé 200g', { sectionId: 192, brandId: 5 }),
      12: prod(12, 'Requeijão Light Danúbio 200g', { sectionId: 192 }),
      13: prod(13, 'Requeijão Cremoso Balde 1,5kg', { sectionId: 192 }),
      14: prod(14, 'Cream Cheese 150g', { sectionId: 192 }),
      15: prod(15, 'Requeijão Cremoso Catupiry 200g', { sectionId: 999 }),
    }
    const pr = { 10: P(9), 11: P(9.5), 12: P(8), 13: P(30), 14: P(6), 15: P(5) }
    const r = need({ name: 'Requeijão cremoso 200g', match: 'exact', productIds: [10], sectionId: 192 })
    expect(chooseProduct(r, ps, pr, []).chosen?.product.id).toBe(11)
    expect(chooseProduct(r, ps, pr, [5]).chosen?.product.id).toBe(12) // Itambé brand blocked → light is next
    expect(chooseProduct({ ...r, deny: [11, 12] }, ps, pr, []).chosen).toBeUndefined() // only wrong sizes/types left
    ps[10].available = true
    expect(chooseProduct(r, ps, pr, []).chosen?.product.id).toBe(10) // back in stock → usual one again
  })
})

describe('the real seeded list', () => {
  const s = migrate({})
  it('every active need has a deptId and sectionId (needed for backups)', () => {
    const missing = s.items.filter((i) => i.active && (!i.sectionId || !i.deptId)).map((i) => i.name)
    expect(missing).toEqual([])
  })
  it('counts start at 0, so the whole list is to buy; totals are consistent', () => {
    for (const i of s.items.filter((x) => x.active)) {
      expect(buyOf(s, i)).toBe(i.target)
      const l = lineOf(s, i)
      if (l.choice.chosen) expect(l.total).toBeCloseTo(l.qty * l.choice.chosen.price, 5)
    }
  })
  it('pack conversion: never buys less than the usual amount', () => {
    for (const i of s.items.filter((x) => x.active)) {
      const l = lineOf(s, i)
      const c = l.choice.chosen
      const ref = PRODUCTS[i.productIds[0]]
      if (!c || !ref) continue
      const a = parseSize(c.product.name), b = parseSize(ref.name)
      if (a && b && a.base === b.base) expect(l.qty * a.amount).toBeGreaterThanOrEqual(l.packages * b.amount - 1e-9)
    }
  })
})

describe('sync between phones', () => {
  const base = migrate({})
  const phoneA: State = { ...base, settings: { ...base.settings, lang: 'en', buttonSide: 'left', onboarded: true, freeDeliveryThreshold: 650 }, inventory: { ...base.inventory, position: 7, scope: 'fresh' } }
  it('the shared document has no per-phone settings', () => {
    const doc: any = sharedPart(phoneA)
    expect(doc.settings.lang).toBeUndefined()
    expect(doc.settings.buttonSide).toBeUndefined()
    expect(doc.settings.onboarded).toBeUndefined()
    expect(doc.settings.freeDeliveryThreshold).toBe(650)
    expect(doc.inventory.position).toBeUndefined()
  })
  it('the other phone gets shared changes but keeps its own language, buttons and place', () => {
    const phoneB: State = { ...base, settings: { ...base.settings, lang: 'pt', buttonSide: 'right', onboarded: true }, inventory: { ...base.inventory, position: 2 } }
    const merged = withLocalDevice(phoneB, sharedPart(phoneA))
    expect(merged.settings.freeDeliveryThreshold).toBe(650)
    expect(merged.settings.lang).toBe('pt')
    expect(merged.settings.buttonSide).toBe('right')
    expect(merged.inventory.position).toBe(2)
  })
  it('a document saved by an older app version still loads (migrate fills new fields)', () => {
    const old = { items: base.items.map(({ deptId: _d, ...i }) => i), settings: { freeDeliveryThreshold: 600 } }
    const m = withLocalDevice(base, old)
    expect(m.items.every((i) => !i.productIds.length || i.deptId !== undefined || !PRODUCTS[i.productIds[0]]?.deptId)).toBe(true)
    expect(m.settings.alertThresholdPct).toBeDefined()
  })
})

describe('live prices', () => {
  it('adds a daily price, marks stock, ignores duplicates, adds shelf neighbours', () => {
    const id = Number(Object.keys(PRODUCTS)[0])
    const before = PRICES[id]?.length ?? 0
    const day = '2099-01-01'
    expect(mergeRows([{ product_id: id, day, price: 10, offer_price: 8, available: false }])).toBe(day)
    mergeRows([{ product_id: id, day, price: 10, offer_price: 8, available: false }])
    expect(PRICES[id].length).toBe(before + 1)
    // a later check the same day replaces the point (and stock) instead of adding another
    mergeRows([{ product_id: id, day, price: 11, offer_price: null, available: true }])
    expect(PRICES[id].length).toBe(before + 1)
    expect(PRICES[id].at(-1)).toMatchObject({ list: 11, sale: undefined })
    expect(PRODUCTS[id].available).toBe(true)
    mergeRows([{ product_id: id, day, price: 10, offer_price: 8, available: false }])
    expect(PRICES[id].at(-1)).toMatchObject({ date: day, list: 10, sale: 8 })
    expect(PRODUCTS[id].available).toBe(false)
    mergeRows([{ product_id: 987654, day, price: 5, offer_price: null, available: true, name: 'Novo 200g', section_id: 192, brand_id: 1, image: 'x.jpg' }])
    expect(PRODUCTS[987654]).toMatchObject({ name: 'Novo 200g', sectionId: 192 })
    expect(choiceFor).toBeTypeOf('function')
  })
})

describe('live order history', () => {
  it('adds new orders once, with their prices as "order" points', () => {
    const n0 = ORDERS.length
    const id = Number(Object.keys(PRODUCTS)[1])
    const o = { created: '2026-12-15T10:00:00.000Z', delivered: '2026-12-16 13:00:00', listTotal: 300, paidTotal: 290, fee: 0,
      lines: [{ productId: id, name: 'x', qty: 2, listPrice: 10, paidPrice: 9 }, { productId: 555555, name: 'Novo Produto 1kg', qty: 1, listPrice: 5, paidPrice: 5 }] }
    expect(mergeOrders([o])).toBe(1)
    expect(mergeOrders([o])).toBe(0) // same order again: ignored
    expect(ORDERS.length).toBe(n0 + 1)
    expect(ORDERS.at(-1)).toMatchObject({ createdAt: '2026-12-15 10:00:00', paidTotal: 290 })
    expect(PRICES[id].filter((p) => p.date === '2026-12-15' && p.source === 'order')).toEqual([{ date: '2026-12-15', list: 10, sale: 9, source: 'order' }])
    expect(PRODUCTS[555555].name).toBe('Novo Produto 1kg')
  })
})

describe('translations', () => {
  it('Portuguese and Swedish have every English text, none empty', () => {
    for (const lang of ['pt', 'sv'] as const) {
      for (const k of Object.keys(STRINGS.en)) {
        const v = (STRINGS[lang] as any)[k]
        expect(v, `${lang}.${k}`).toBeTruthy()
      }
    }
  })
})
