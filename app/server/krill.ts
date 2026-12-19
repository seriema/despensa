/**
 * Krill (VipCommerce) client for the SERVER side (Vercel functions, São Paulo region).
 * TypeScript port of src/stores/krill/krillCart.reference.js, but token-based instead of cookie-based.
 *
 * Auth: the household connects its Krill account once; the server keeps the customer token
 * (`cliente-token`, a JWT with no expiry – verified still valid after 31 days) and sends it as
 * `Authorization: Bearer`. `sessao-id` is not needed (verified 2026-12-19). If Krill sends a refreshed
 * token in the `X-Auth-Upgrade` response header, `onTokenUpgrade` is called so it can be stored.
 * A 401 means the household must reconnect.
 *
 * Endpoints and behaviour: docs/KRILL_API.md. Quantities sent to the cart are ABSOLUTE.
 * Safety: this client can fill/edit the cart but has no method to place an order – by design.
 */

const API = 'https://services.vipcommerce.com.br/api-admin/v1/org/216/'
const CFG = { filial: 1, cd: 20, domain: 'lojasredekrill.com.br', org: '216' }
const CD = `filial/${CFG.filial}/centro_distribuicao/${CFG.cd}/loja/`

export class KrillAuthError extends Error {
  constructor() {
    super('Krill session expired or invalid – reconnect the Krill account')
  }
}

export interface KrillProduct {
  id: number
  name: string
  price: number // list price
  offerPrice: number | null // price on offer today, if any
  available: boolean
  qtyMax: number
  qtyMin: number
  unit: string
  sectionId?: number
  brandId?: number
  image?: string
}

export interface CartLine { productId: number; itemId: number; qty: number; unitPrice: number; name: string }
export interface Cart { cartId: number | null; total: number; units: number; minOrder: number | null; weightKg: number; lines: CartLine[] }

export interface FillReport {
  added: { productId: number; qty: number }[]
  unavailable: { productId: number; reason: string }[]
  clamped: { productId: number; requested: number; set: number }[]
  failed: { productId: number; reason: string }[]
  cart: Cart
}

const num = (v: unknown) => (v == null || v === '' ? null : Number(v))

/** Krill lists come as an array, or wrapped ({ produtos: [...] } / { itens: [...] }) depending on the endpoint. */
function productList(data: any): any[] | null {
  if (Array.isArray(data)) return data
  for (const k of ['produtos', 'itens', 'items', 'data']) if (Array.isArray(data?.[k])) return data[k]
  return null
}

/** Keys and types of a JSON value, two levels deep (never values) – safe to show in diagnostics. */
function shapeOf(v: any, depth = 0): string {
  if (Array.isArray(v)) return `[${v.length}]${v.length && depth < 1 ? shapeOf(v[0], depth + 1) : ''}`
  if (v && typeof v === 'object') return depth > 1 ? '{…}' : `{${Object.keys(v).slice(0, 15).map((k) => k + ':' + shapeOf(v[k], depth + 1)).join(',')}}`
  return typeof v
}

export class KrillClient {
  constructor(
    private token: string,
    private onTokenUpgrade?: (newToken: string) => Promise<void> | void,
  ) {}

  private async call(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; ok: boolean; data: any; error?: string }> {
    const res = await fetch(API + path, {
      method: init.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        DomainKey: CFG.domain,
        OrganizationId: CFG.org,
        Authorization: `Bearer ${this.token}`,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    })
    const upgraded = res.headers.get('x-auth-upgrade')
    if (upgraded && upgraded !== this.token) {
      this.token = upgraded
      await this.onTokenUpgrade?.(upgraded)
    }
    if (res.status === 401) throw new KrillAuthError()
    let j: any = null
    try { j = await res.json() } catch { /* non-JSON */ }
    return { status: res.status, ok: res.ok && j?.success !== false, data: j?.data, error: j?.error?.message ?? j?.error ?? j?.message }
  }

  private toProduct(p: any): KrillProduct {
    return {
      id: p.produto_id,
      name: String(p.descricao ?? '').trim(),
      price: Number(p.preco),
      offerPrice: p.em_oferta && p.oferta ? num(p.oferta.preco_oferta) : null,
      available: !!p.disponivel && (num(p.quantidade_maxima) ?? 0) > 0,
      qtyMax: num(p.quantidade_maxima) ?? 0,
      qtyMin: num(p.quantidade_minima) ?? 1,
      unit: p.unidade_sigla,
      sectionId: p.classificacao_mercadologica_id ?? undefined,
      brandId: p.marca_id ?? undefined,
      image: p.imagem ?? undefined,
    }
  }

  /** One product with today's price/availability; null if Krill no longer sells it. */
  async product(id: number): Promise<KrillProduct | null> {
    const r = await this.call(`${CD}produtos/${id}/detalhes`)
    const p = r.data?.produto
    return r.ok && p ? this.toProduct(p) : null
  }

  /** All products in a Krill section (e.g. "Leite Integral") – alternatives for "any brand, cheapest". */
  async section(deptId: number, sectionId: number, maxPages = 5): Promise<KrillProduct[]> {
    const out: KrillProduct[] = []
    for (let page = 1; page <= maxPages; page++) {
      const r = await this.call(`${CD}classificacoes_mercadologicas/departamentos/${deptId}/produtos?page=${page}&secao=${sectionId}`)
      this.lastSectionReply = { status: r.status, ok: r.ok, shape: shapeOf(r.data), error: r.error }
      const list = productList(r.data)
      if (!r.ok || !list) break
      out.push(...list.map((p: any) => this.toProduct(p)))
      if (list.length < 20) break
    }
    return out
  }

  /** What Krill answered to the last section call (status + JSON shape, no content) – for diagnostics. */
  lastSectionReply?: { status: number; ok: boolean; shape: string; error?: string }

  /** Order history pages (online orders only – in-store purchases are not in Krill's history). */
  async orders(page = 1): Promise<any[]> {
    const r = await this.call(`filial/${CFG.filial}/loja/compras/N?page=${page}`)
    return r.ok && Array.isArray(r.data) ? r.data : []
  }

  async cart(): Promise<Cart> {
    const r = await this.call(`${CD}carrinhos`)
    const d = r.data
    if (!d) return { cartId: null, total: 0, units: 0, minOrder: null, weightKg: 0, lines: [] }
    return {
      cartId: d.carrinho_id,
      total: Number(d.preco),
      units: d.quantidade,
      minOrder: num(d.valor_minimo),
      weightKg: Number(d.peso_total ?? 0),
      lines: (d.itens ?? []).map((it: any) => ({
        productId: it.produto_id,
        itemId: it.item_id,
        qty: Number(it.quantidade),
        unitPrice: Number(it.oferta?.preco_oferta ?? it.preco),
        name: it.descricao,
      })),
    }
  }

  /** Set the ABSOLUTE quantity of a product in the cart (creates the line if missing). */
  async setQty(productId: number, qty: number, existingItemId?: number) {
    return this.call(`${CD}carrinhos/atualizar_item/omnichannel`, {
      method: 'POST',
      body: { mercadoria_id: productId, quantidade: qty, observacao: '', tipo: 1, item_id: existingItemId ?? productId },
    })
  }

  /**
   * Put a shopping list into the household's Krill cart. The cart is shared with the website and the
   * household's own manual edits, so lines already there are never lowered or removed: each product ends
   * up at max(what's in the cart, what the list wants). That also makes pressing "Fill cart" twice safe
   * (no doubled quantities). Never places an order: the household finishes checkout on Krill themselves.
   */
  async fillCart(list: { productId: number; qty: number }[]): Promise<FillReport> {
    const report: FillReport = { added: [], unavailable: [], clamped: [], failed: [], cart: await this.cart() }
    for (const want of list) {
      const p = await this.product(want.productId)
      if (!p) { report.failed.push({ productId: want.productId, reason: 'no longer sold' }); continue }
      if (!p.available) { report.unavailable.push({ productId: p.id, reason: 'out of stock' }); continue }
      const line = report.cart.lines.find((l) => l.productId === p.id)
      let target = Math.max(line?.qty ?? 0, want.qty)
      if (line && line.qty >= want.qty) { report.added.push({ productId: p.id, qty: line.qty }); continue } // already enough
      target = Math.max(target, p.qtyMin || 1)
      if (target > p.qtyMax) { report.clamped.push({ productId: p.id, requested: target, set: p.qtyMax }); target = p.qtyMax }
      const r = await this.setQty(p.id, target, line?.itemId)
      if (r.ok) report.added.push({ productId: p.id, qty: target })
      else if (/indispon/i.test(r.error ?? '')) report.unavailable.push({ productId: p.id, reason: r.error ?? 'unavailable' })
      else report.failed.push({ productId: p.id, reason: `${r.status} ${r.error ?? ''}`.trim() })
    }
    report.cart = await this.cart()
    return report
  }
}
