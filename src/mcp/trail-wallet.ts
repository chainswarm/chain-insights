import type { NativeWallet } from '../investigation/payments/native-trail.js'
import { EXCHANGE_ROLES } from './graph-schema.js'
import { serviceRole, type ExchangeContact } from './result/payments.js'

export type TrailWallet = NativeWallet & { disputed?: true }

export function exchangeRole(w?: TrailWallet): ExchangeContact['role'] | undefined {
  if (!w || w.disputed) return
  return (
    EXCHANGE_ROLES.find((r) => w.roles.includes(r)) ??
    (w.roles.includes('exchange') ? 'exchange' : undefined)
  )
}

// Each fact has its own subject. A name from an ordinary profile cannot
// supply the missing exchange name on a different observation.
export function mergeWallet(prior: TrailWallet | undefined, info: TrailWallet): TrailWallet {
  const roles = [...new Set([...(prior?.roles ?? []), ...info.roles])]
  const a = exchangeRole(prior) && prior?.name
  const b = exchangeRole(info) && info.name
  if (
    prior?.disputed ||
    info.disputed ||
    EXCHANGE_ROLES.filter((r) => roles.includes(r)).length > 1 ||
    (a && b && a !== b)
  )
    return { roles: ['service'], disputed: true }
  return { ...prior, roles, name: b ?? a }
}

export function otherService(w?: TrailWallet) {
  if (!w || w.disputed || exchangeRole(w)) return
  return serviceRole.options.find((r) => w.roles.includes(r))
}

export function sharedWallet(w?: TrailWallet) {
  const role = exchangeRole(w)
  return Boolean(w?.disputed || (role && role !== 'deposit') || otherService(w))
}
