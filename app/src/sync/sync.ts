/**
 * What is shared between the phones of a home, and what stays on each phone.
 *
 * Shared: the list, targets, counts, prices, blocked products, address, delivery threshold…
 * Per phone: language (Alice may prefer Portuguese), button side, count view, whether the tutorial
 * was seen, and where in the count walk this phone is. Those never overwrite the other phone.
 */
import { migrate, type State } from '../state/store'

const DEVICE_SETTINGS = ['lang', 'buttonSide', 'countView', 'onboarded'] as const

/** The part of the state that is saved to the home (device-only fields removed). */
export function sharedPart(s: State): unknown {
  const settings: Record<string, unknown> = { ...s.settings }
  for (const k of DEVICE_SETTINGS) delete settings[k]
  const { position: _p, scope: _s, ...inventory } = s.inventory as State['inventory'] & Record<string, unknown>
  return { ...s, settings, inventory }
}

/** The home's state as this phone should show it: shared fields from the home, device fields kept. */
export function withLocalDevice(local: State, remoteDoc: unknown): State {
  const r = migrate(remoteDoc as object)
  const settings = { ...r.settings }
  for (const k of DEVICE_SETTINGS) (settings as Record<string, unknown>)[k] = local.settings[k]
  return { ...r, settings, inventory: { ...r.inventory, position: local.inventory.position, scope: local.inventory.scope } }
}
