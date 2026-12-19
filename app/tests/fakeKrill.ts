/**
 * A fake Krill (VipCommerce) API for tests: products, a cart and order history in memory.
 * install() replaces global fetch; requests that don't match a route fail the test loudly.
 */
export interface FakeProduct {
  id: number; name: string; price: number; offer?: number; available?: boolean; qtyMax?: number; qtyMin?: number
  sectionId?: number; deptId?: number; brandId?: number
}

export class FakeKrill {
  products = new Map<number, FakeProduct>()
  cart = new Map<number, number>() // productId → qty
  validTokens = new Set(['GOOD'])
  upgradeTo?: string // send X-Auth-Upgrade once
  failSetFor = new Set<number>() // setQty returns 500 for these
  orders: any[] = []
  calls: { method: string; path: string; body?: any; auth?: string }[] = []

  add(...ps: FakeProduct[]) { for (const p of ps) this.products.set(p.id, { available: true, qtyMax: 10, qtyMin: 1, ...p }); return this }

  private wire(p: FakeProduct) {
    return {
      produto_id: p.id, descricao: p.name, preco: String(p.price),
      em_oferta: p.offer != null, oferta: p.offer != null ? { preco_oferta: String(p.offer) } : null,
      disponivel: p.available, quantidade_maxima: p.available ? p.qtyMax : 0, quantidade_minima: p.qtyMin,
      unidade_sigla: 'UN', classificacao_mercadologica_id: p.sectionId, marca_id: p.brandId, imagem: `${p.id}.jpg`,
    }
  }

  private res(status: number, body: unknown, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
  }

  handle = async (url: string, init: RequestInit = {}) => {
    const u = new URL(url)
    const path = u.pathname.replace('/api-admin/v1/org/216/', '')
    const method = init.method ?? 'GET'
    const auth = (init.headers as Record<string, string>)?.Authorization?.replace('Bearer ', '')
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    this.calls.push({ method, path, body, auth })
    if (!auth || !this.validTokens.has(auth)) return this.res(401, { success: false, error: 'Token not provided.' })
    const extra: Record<string, string> = {}
    if (this.upgradeTo) { extra['x-auth-upgrade'] = this.upgradeTo; this.validTokens.add(this.upgradeTo); this.upgradeTo = undefined }

    let m: RegExpMatchArray | null
    if ((m = path.match(/loja\/produtos\/(\d+)\/detalhes$/))) {
      const p = this.products.get(+m[1])
      return p ? this.res(200, { success: true, data: { produto: this.wire(p) } }, extra) : this.res(404, { success: false, error: 'not found' }, extra)
    }
    if ((m = path.match(/departamentos\/(\d+)\/produtos$/))) {
      const sec = +(u.searchParams.get('secao') ?? 0)
      const list = [...this.products.values()].filter((p) => p.sectionId === sec && p.deptId === +m![1]).map((p) => this.wire(p))
      return this.res(200, { success: true, data: u.searchParams.get('page') === '1' ? list : [] }, extra)
    }
    if (path.endsWith('loja/carrinhos') && method === 'GET') {
      if (!this.cart.size) return this.res(200, { success: true, data: null }, extra)
      const itens = [...this.cart].map(([id, q]) => ({ produto_id: id, item_id: 9000 + id, quantidade: q, preco: this.products.get(id)!.price, descricao: this.products.get(id)!.name }))
      const preco = itens.reduce((a, i) => a + i.quantidade * Number(i.preco), 0)
      return this.res(200, { success: true, data: { carrinho_id: 'c1', preco, quantidade: itens.reduce((a, i) => a + i.quantidade, 0), valor_minimo: 99, itens } }, extra)
    }
    if (path.endsWith('carrinhos/atualizar_item/omnichannel') && method === 'POST') {
      const p = this.products.get(body.mercadoria_id)
      if (!p || !p.available) return this.res(400, { success: false, error: 'Produto indisponível' }, extra)
      if (this.failSetFor.has(p.id)) return this.res(500, { success: false, error: 'boom' }, extra)
      if (body.quantidade > p.qtyMax!) return this.res(400, { success: false, error: 'over max' }, extra)
      const existing = this.cart.has(p.id)
      if (existing && body.item_id !== 9000 + p.id) return this.res(400, { success: false, error: 'wrong item_id' }, extra)
      this.cart.set(p.id, body.quantidade)
      return this.res(200, { success: true, data: {} }, extra)
    }
    if (path.match(/loja\/compras\/N$/)) {
      const page = +(u.searchParams.get('page') ?? 1)
      return this.res(200, { success: true, data: page === 1 ? this.orders : [] }, extra)
    }
    throw new Error(`FakeKrill: no route for ${method} ${path}`)
  }

  install() {
    globalThis.fetch = ((url: string, init?: RequestInit) => this.handle(String(url), init)) as typeof fetch
    return this
  }

  /** Any call that could place an order? (The app must never do that.) */
  orderCalls() { return this.calls.filter((c) => /finalizar|checkout\/(?!calcular)|pedido|compras\/(?!N)/i.test(c.path) && c.method !== 'GET') }
}
