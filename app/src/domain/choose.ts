/**
 * Picking the product to buy for a need, and comparing package sizes fairly.
 * Pure functions; the Krill client supplies live alternatives/prices in the real app.
 */
import type { Item, PricePoint, Product } from './types'

export interface Size { amount: number; base: 'kg' | 'L' | 'un' }

/** Parse package size from a Krill name: "500g", "1kg", "900ml", "1l", "Com 30un", "4 Unidades". */
export function parseSize(name: string): Size | undefined {
  const n = name.toLowerCase().replace(',', '.')
  let m = n.match(/(\d+(?:\.\d+)?)\s?kg\b/)
  if (m) return { amount: +m[1], base: 'kg' }
  m = n.match(/(\d+(?:\.\d+)?)\s?g\b/)
  if (m) return { amount: +m[1] / 1000, base: 'kg' }
  m = n.match(/(\d+(?:\.\d+)?)\s?ml\b/)
  if (m) return { amount: +m[1] / 1000, base: 'L' }
  m = n.match(/(\d+(?:\.\d+)?)\s?l\b/)
  if (m) return { amount: +m[1], base: 'L' }
  m = n.match(/(\d+)\s?(?:un\b|unidades)/)
  if (m && +m[1] > 1) return { amount: +m[1], base: 'un' }
  if (/\bun\.?$/.test(n.trim())) return { amount: 1, base: 'un' } // "Esponja Multiuso Brilhus Un"
}

/** Human label for a pack size: "500 g", "1 kg", "900 ml", "12 un". */
export function sizeLabel(name: string): string | undefined {
  const z = parseSize(name)
  if (!z) return
  const n = (x: number) => String(+x.toFixed(2)).replace('.', ',')
  if (z.base === 'kg') return z.amount < 1 ? `${n(z.amount * 1000)} g` : `${n(z.amount)} kg`
  if (z.base === 'L') return z.amount < 1 ? `${n(z.amount * 1000)} ml` : `${n(z.amount)} L`
  return `${z.amount} un`
}

/**
 * Words that make a product a different KIND of product (diet versions, flavours), as they appear in
 * Krill names without accents. Used only when picking a stand-in for an out-of-stock product.
 */
const VARIANT_WORDS = new Set([
  'light', 'zero', 'lactose', 'diet', 'fit', 'sem', 'integral', 'desnatado', 'semidesnatado', 'proteico', 'vegano',
  'sabor', 'cheddar', 'azeitona', 'azeitonas', 'cebola', 'caramelizada', 'bacon', 'ervas', 'tomate', 'alho', 'pimenta',
  'picante', 'queijos', 'morango', 'chocolate', 'baunilha', 'coco', 'limao', 'laranja', 'uva', 'maca', 'mel', 'acucar',
  'canela', 'banana', 'frutas', 'castanha', 'amendoim', 'cafe', 'leite',
])

export interface Option {
  product: Product
  price: number // what you'd pay per package today (offer price if on offer)
  onSale: boolean
  perBase?: { value: number; base: Size['base'] }
  blocked?: 'product' | 'brand'
  unavailable?: boolean
  /** Pack is more than 2× or less than ½ the size the household is used to (never swap a 500 g for a 10 kg). */
  wrongSize?: boolean
}

export interface Choice {
  chosen?: Option
  options: Option[] // all known options, best first (blocked/unavailable last)
  comparedBy: 'unit' | 'package'
}

/** Latest known price of a product: daily check if any, else last order. */
export function todayPrice(h: PricePoint[] | undefined) {
  const l = h?.[h.length - 1]
  return l ? { price: l.sale ?? l.list, onSale: !!l.sale } : undefined
}

export function chooseProduct(
  item: Item,
  products: Record<number, Product>,
  prices: Record<number, PricePoint[]>,
  denyBrands: number[],
  /** Product bought last time. Kept unless another is ≥ 2 % cheaper – avoids switching brands for pennies. */
  preferId?: number,
): Choice {
  const ids = item.match === 'exact' ? item.productIds.slice(0, 1) : item.productIds
  const refId = preferId ?? item.productIds[0]
  const refSize = products[refId] && parseSize(products[refId].name)
  const opts: Option[] = []
  for (const id of ids) {
    const product = products[id]
    const tp = todayPrice(prices[id])
    if (!product || !tp) continue
    const size = parseSize(product.name)
    opts.push({
      product,
      price: tp.price,
      onSale: tp.onSale,
      perBase: size ? { value: tp.price / size.amount, base: size.base } : undefined,
      blocked: item.deny.includes(id) ? 'product' : product.brandId && denyBrands.includes(product.brandId) ? 'brand' : undefined,
      unavailable: !product.available || product.discontinued,
      wrongSize: !!(refSize && size && size.base === refSize.base && (size.amount > refSize.amount * 2 || size.amount < refSize.amount / 2)),
    })
  }
  let usable = opts.filter((o) => !o.blocked && !o.unavailable && !o.wrongSize)
  // Backup: none of the need's own products can be bought → pick a stand-in from the same Krill shelf.
  // It shows up as a swap the user must OK before the cart is filled. Rules, in order:
  //  1. same product type: the name starts like the usual one ("Requeijão…", not "Produto cremoso… requeijão")
  //  2. no new VARIANT (light, zero, lactose-free, a flavour…) that the usual product doesn't have –
  //     a different brand is fine, a different kind of product is not
  //  3. closest name to what is usually bought: most shared words, then fewest extra words
  //  4. similar pack size (within ±25 % if any exist, so 300 g isn't replaced by 2 × 250 g)
  //  5. cheapest per kg/L/unit
  if (!usable.length && item.sectionId) {
    const words = (x: string) =>
      x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !/\d/.test(w))
    const usual = words(products[refId]?.name ?? item.name)
    const backups: { o: Option; variants: number; shared: number; extra: number; sizeOff: number }[] = []
    for (const product of Object.values(products)) {
      if (product.sectionId !== item.sectionId || ids.includes(product.id)) continue
      const w = words(product.name)
      if (!usual.length || w[0] !== usual[0]) continue // rule 1
      const tp = todayPrice(prices[product.id])
      if (!tp || !product.available || product.discontinued) continue
      const size = parseSize(product.name)
      if (refSize && (!size || size.base !== refSize.base || size.amount > refSize.amount * 2 || size.amount < refSize.amount / 2)) continue
      if (item.deny.includes(product.id) || (product.brandId && denyBrands.includes(product.brandId))) continue
      backups.push({
        o: { product, price: tp.price, onSale: tp.onSale, perBase: size ? { value: tp.price / size.amount, base: size.base } : undefined },
        variants: w.filter((x) => VARIANT_WORDS.has(x) && !usual.includes(x)).length,
        shared: w.filter((x) => usual.includes(x)).length,
        extra: w.filter((x) => !usual.includes(x)).length,
        sizeOff: refSize && size ? Math.abs(Math.log(size.amount / refSize.amount)) : 0,
      })
    }
    const minVariants = Math.min(...backups.map((b) => b.variants))
    let best = backups.filter((b) => b.variants === minVariants)
    const maxShared = Math.max(0, ...best.map((b) => b.shared))
    best = best.filter((b) => b.shared === maxShared)
    const minExtra = Math.min(...best.map((b) => b.extra))
    best = best.filter((b) => b.extra === minExtra)
    if (best.some((b) => b.sizeOff <= Math.log(1.25))) best = best.filter((b) => b.sizeOff <= Math.log(1.25))
    opts.push(...best.map((b) => b.o))
    usable = opts.filter((o) => !o.blocked && !o.unavailable && !o.wrongSize)
  }
  // Compare per kg/L/unit only when every usable option has a size in the same dimension.
  const byUnit = usable.length > 1 && usable.every((o) => o.perBase && o.perBase.base === usable[0].perBase!.base)
  const key = (o: Option) => (byUnit ? o.perBase!.value : o.price)
  usable.sort((a, b) => key(a) - key(b))
  const pref = usable.find((o) => o.product.id === preferId)
  if (pref && usable[0] !== pref && key(usable[0]) > key(pref) * 0.98) {
    usable.splice(usable.indexOf(pref), 1)
    usable.unshift(pref)
  }
  const rest = opts.filter((o) => !usable.includes(o))
  return { chosen: usable[0], options: [...usable, ...rest], comparedBy: byUnit ? 'unit' : 'package' }
}
