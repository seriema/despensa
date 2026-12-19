# Testing Despensa

Two layers:

1. **Automated** – `cd app && npm test` (vitest, 53 tests; also runs on every build, so a failing test
   blocks the Vercel deploy). Covers: product choice, pack sizes, backups for out-of-stock, the real
   seeded list, sync between phones (fake server, two phones), live price merging, the Krill client
   against a fake Krill, and the `/api/krill`, `/api/cart`, `/api/prices` endpoints with a fake database.
2. **End to end** – the checklist below, run in Chrome on the live app
   (https://despensa-tawny-seven.vercel.app). Use a second origin
   (https://despensa-git-main-seriema.vercel.app) as "the other phone": it has its own storage.

Rules for E2E runs: the Krill cart is real (Alice's account) – empty it after any fill test.
Never press "Finalizar compra" on Krill.

## Checklist

| # | Case | Steps | Expected |
|---|------|-------|----------|
| 1 | Health | open `/api/check` | `krill.reachable: true`, `database.ok: true`, region `gru1` |
| 2 | New phone, no link | fresh origin, open app | Tutorial: language → how → **Home** step; Continue disabled until joined/started; no "demo" texts |
| 3 | Join with typed code | laptop: Invite → code; phone: type code → Join | Phone gets the home's list, tutorial ends; laptop status "In sync" |
| 4 | Join with link | open `/?join=CODE` | Lands on Home tab directly, address bar has no `?join` |
| 5 | Used / wrong code | open same link again, or type `ZZZZZZ` | "That code doesn't work…"; phone has no home; Buy tab says to join |
| 6 | Live sync both ways | change free-delivery amount on each side | Other side updates within ~3 s |
| 7 | Per-phone settings | switch language / button side on one | Other side unchanged |
| 8 | Krill status shared | Settings on 2nd phone | "✓ Connected since …" (no token visible anywhere) |
| 9 | Krill connect errors | paste `hello`; paste `a.b.c` | "doesn't look like the token"; "Krill didn't accept it" |
| 10 | Prices today | open Prices tab | "✓ Prices checked today"; alerts dated today; Update now works |
| 11 | Backup for out of stock | Buy → review | Requeijão (Vigor out of stock) shows as a swap to another *cremoso 200 g*, not light/1,5 kg/cream cheese |
| 12 | Free delivery wording | list under / over R$ 600 | "Missing for free delivery R$ x" / "✓ Free delivery reached" |
| 13 | Swaps block filling | Buy → review with swaps | Fill button says "Answer N swaps first" until each is OK'd / "Not this one" |
| 14 | "Not this one" | press it on a swap | Next option is offered; product goes to Never buy for that need |
| 15 | Fill cart | confirm → wait | "Cart filled", Krill total ≈ app estimate, problems listed (out of stock / max) |
| 16 | Cart on Krill | Krill site (logged in as Alice) → 🛒 | Same items/total as the app reported |
| 17 | Fill twice | press Fill again | Quantities unchanged (no doubling) |
| 18 | Manual items kept | add an item on Krill, then Fill | That item is still in the cart |
| 19 | Krill not connected | Disconnect in Settings → Fill | "Connect Krill in Settings first"; reconnect afterwards |
| 20 | No ordering | inspect network during fill | Only `carrinhos` calls; nothing to checkout/finalizar |
| 21 | Offline | DevTools offline → reload | App opens from cache with last prices; sync status shows error, no crash |
| 22 | Old version | open johansson.jp/despensa | Banner pointing to the real app |
| 23 | Backup import | export on one, import on joined phone | List/counts replaced for both phones |
| 24 | Languages | PT and SV on every tab | No English leftovers, no `{placeholders}` |
| 25 | Daily job | next morning | Prices tab shows the new day without opening Update now |

Results go in PLAN.md → Status with the date.
