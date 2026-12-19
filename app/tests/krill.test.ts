import { beforeEach, describe, expect, it } from 'vitest'
import { KrillAuthError, KrillClient } from '../server/krill'
import { FakeKrill } from './fakeKrill'

let k: FakeKrill
beforeEach(() => {
  k = new FakeKrill().install().add(
    { id: 1, name: 'Arroz 5kg', price: 25 },
    { id: 2, name: 'Feijão 1kg', price: 8, offer: 7 },
    { id: 3, name: 'Requeijão Vigor 200g', price: 9, available: false },
    { id: 4, name: 'Detergente 500ml', price: 2.5, qtyMax: 3 },
    { id: 5, name: 'Leite 1L', price: 5, qtyMin: 2 },
  )
})

describe('KrillClient', () => {
  it('reads a product with offer price and availability', async () => {
    const c = new KrillClient('GOOD')
    expect(await c.product(2)).toMatchObject({ id: 2, price: 8, offerPrice: 7, available: true })
    expect(await c.product(3)).toMatchObject({ available: false })
    expect(await c.product(999)).toBeNull()
  })

  it('throws KrillAuthError on a bad token', async () => {
    await expect(new KrillClient('BAD').product(1)).rejects.toBeInstanceOf(KrillAuthError)
  })

  it('saves an upgraded token and keeps using it', async () => {
    let saved = ''
    k.upgradeTo = 'NEW'
    const c = new KrillClient('GOOD', (t) => { saved = t })
    await c.product(1)
    expect(saved).toBe('NEW')
    k.validTokens.delete('GOOD')
    expect(await c.product(1)).not.toBeNull() // now authenticates with NEW
  })

  it('fills an empty cart and reports the total', async () => {
    const r = await new KrillClient('GOOD').fillCart([{ productId: 1, qty: 2 }, { productId: 2, qty: 3 }])
    expect(r.added).toEqual([{ productId: 1, qty: 2 }, { productId: 2, qty: 3 }])
    expect(r.cart.total).toBe(2 * 25 + 3 * 8)
    expect([...k.cart]).toEqual([[1, 2], [2, 3]])
  })

  it('is idempotent: filling twice does not double quantities', async () => {
    const c = new KrillClient('GOOD')
    await c.fillCart([{ productId: 1, qty: 2 }])
    await c.fillCart([{ productId: 1, qty: 2 }])
    expect(k.cart.get(1)).toBe(2)
  })

  it('keeps what the household already put in the cart (never lowers)', async () => {
    k.cart.set(1, 4)
    const r = await new KrillClient('GOOD').fillCart([{ productId: 1, qty: 2 }, { productId: 2, qty: 1 }])
    expect(k.cart.get(1)).toBe(4)
    expect(k.cart.get(2)).toBe(1)
    expect(r.failed).toEqual([])
  })

  it('raises a line already in the cart using its item_id', async () => {
    k.cart.set(1, 1)
    await new KrillClient('GOOD').fillCart([{ productId: 1, qty: 3 }])
    expect(k.cart.get(1)).toBe(3)
  })

  it('skips out-of-stock and discontinued products, clamps to max, respects min', async () => {
    const r = await new KrillClient('GOOD').fillCart([
      { productId: 3, qty: 1 }, { productId: 999, qty: 1 }, { productId: 4, qty: 5 }, { productId: 5, qty: 1 },
    ])
    expect(r.unavailable.map((x) => x.productId)).toEqual([3])
    expect(r.failed.map((x) => x.productId)).toEqual([999])
    expect(r.clamped).toEqual([{ productId: 4, requested: 5, set: 3 }])
    expect(k.cart.get(4)).toBe(3)
    expect(k.cart.get(5)).toBe(2)
  })

  it('reports a Krill error for one line and still fills the rest', async () => {
    k.failSetFor.add(1)
    const r = await new KrillClient('GOOD').fillCart([{ productId: 1, qty: 1 }, { productId: 2, qty: 1 }])
    expect(r.failed.map((x) => x.productId)).toEqual([1])
    expect(k.cart.get(2)).toBe(1)
  })

  it('never calls anything that could place an order', async () => {
    const c = new KrillClient('GOOD')
    await c.fillCart([{ productId: 1, qty: 1 }])
    await c.cart()
    expect(k.orderCalls()).toEqual([])
    expect(Object.getOwnPropertyNames(KrillClient.prototype).filter((n) => /order|checkout|finali|pedido/i.test(n))).toEqual(['orders'])
  })

  it('lists a section', async () => {
    k.add({ id: 10, name: 'Requeijão Itambé 200g', price: 9.5, sectionId: 192, deptId: 11 }, { id: 11, name: 'Requeijão Danúbio 200g', price: 8, sectionId: 192, deptId: 11 })
    const s = await new KrillClient('GOOD').section(11, 192)
    expect(s.map((p) => p.id).sort()).toEqual([10, 11])
  })
})
