/**
 * GET /api/history – the household's Krill online order history, for the first-run import
 * (starting list, targets, price history). Compact shape; cancelled orders dropped.
 */
import { db, json, krillFor, member } from '../server/lib.js'
import { KrillAuthError } from '../server/krill.js'

export async function GET(req: Request) {
  const admin = db()
  try {
    const { householdId } = await member(req, admin)
    const krill = await krillFor(admin, householdId)
    if (!krill) return json({ error: 'krill not connected' }, 409)
    const orders: any[] = []
    for (let page = 1; page <= 10; page++) {
      const batch = await krill.orders(page)
      orders.push(...batch)
      if (batch.length < 20) break
    }
    return json(
      orders
        .filter((o) => o.status_cliente !== 'Cancelada')
        .map((o) => ({
          created: o.created, delivered: o.data_entrega, listTotal: o.valor_inicial, paidTotal: o.valor_final, fee: o.frete,
          lines: (o.produtos ?? []).map((p: any) => ({
            productId: p.produto_id, name: String(p.descricao).trim(), qty: p.quantidade, unit: p.unidade_sigla,
            listPrice: p.preco, paidPrice: p.preco_venda, dept: p.departamento?.descricao, image: p.imagem,
          })),
        })),
    )
  } catch (e) {
    if (e instanceof Response) return e
    if (e instanceof KrillAuthError) return json({ error: 'krill reconnect needed' }, 409)
    return json({ error: String(e) }, 500)
  }
}
