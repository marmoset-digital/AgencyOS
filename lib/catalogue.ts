// Catalogue helpers shared by the Services screen, the proposal builder, billing and the
// Xero invoice code. Pure functions only (no database, no React) so every screen agrees on
// what a catalogue item costs and how it is billed.
//
// Prices are ex GST. The item code is shared with Xero: one code per service, identical in
// both systems, never reused or changed once it has been invoiced.

export const PRICING_TYPES = ['fixed', 'subscription', 'yearly', 'hourly'] as const
export type PricingType = (typeof PRICING_TYPES)[number]

export const PRICE_BASES = ['set', 'from', 'per_client'] as const
export type PriceBasis = (typeof PRICE_BASES)[number]

export interface CatalogueItem {
  id: string
  name: string
  item_code?: string | null
  pricing_type: string
  price_basis?: string | null
  fixed_price: number | null
  monthly_fee: number | null
  yearly_fee?: number | null
  hourly_rate: number | null
}

// Xero allows 30 characters for an item code. We keep to upper case letters, digits and
// dashes so a code reads the same in both systems and in reports.
const ITEM_CODE_RE = /^[A-Z0-9][A-Z0-9-]{0,29}$/

/** Tidy a typed code: trim, upper case. Blank means "no code". */
export function normaliseItemCode(raw: unknown): string | null {
  const v = String(raw ?? '').trim().toUpperCase()
  return v === '' ? null : v
}

/** Null when the code is fine, otherwise a sentence for the form. */
export function itemCodeProblem(code: string | null): string | null {
  if (code === null) return null
  if (code.length > 30) return 'An item code can be 30 characters at most (Xero’s limit).'
  if (!ITEM_CODE_RE.test(code)) return 'Use only letters, digits and dashes in an item code, starting with a letter or digit.'
  return null
}

export function priceBasis(s: Pick<CatalogueItem, 'price_basis'>): PriceBasis {
  return (PRICE_BASES as readonly string[]).includes(s.price_basis ?? '') ? (s.price_basis as PriceBasis) : 'set'
}

/** The catalogue price, ex GST. Null when the item is priced per client or has no price yet. */
export function cataloguePrice(s: CatalogueItem): number | null {
  if (priceBasis(s) === 'per_client') return null
  const raw =
    s.pricing_type === 'fixed' ? s.fixed_price
    : s.pricing_type === 'subscription' ? s.monthly_fee
    : s.pricing_type === 'yearly' ? s.yearly_fee
    : s.pricing_type === 'hourly' ? s.hourly_rate
    : null
  if (raw == null) return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

/** How a recurring charge for this item is billed. Null when the item is not a recurring one. */
export function chargeCadence(s: Pick<CatalogueItem, 'pricing_type'>): 'monthly' | 'yearly' | null {
  if (s.pricing_type === 'subscription') return 'monthly'
  if (s.pricing_type === 'yearly') return 'yearly'
  return null
}

function dollars(n: number): string {
  const whole = Number.isInteger(n)
  return '$' + n.toLocaleString('en-AU', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })
}

const SUFFIX: Record<string, string> = { fixed: '', subscription: '/mo', yearly: '/yr', hourly: '/hr' }
const NOUN: Record<string, string> = { fixed: 'Fixed', subscription: 'Monthly', yearly: 'Yearly', hourly: 'Hourly' }

/** "$100/mo", "from $2,500", "Set per client /yr" and so on. Always ex GST. */
export function priceLabel(s: CatalogueItem): string {
  const suffix = SUFFIX[s.pricing_type] ?? ''
  const basis = priceBasis(s)
  if (basis === 'per_client') return `Set per client${suffix ? ' ' + suffix : ''}`
  const p = cataloguePrice(s)
  if (p == null) return NOUN[s.pricing_type] ?? s.pricing_type
  const amount = `${dollars(p)}${suffix}`
  return basis === 'from' ? `from ${amount}` : amount
}

/**
 * True when a recurring charge linked to this item is billed at a different amount from
 * today's catalogue price. Only meaningful for 'set' prices: 'from' and 'per_client' items
 * are expected to differ client by client.
 */
export function isOffCataloguePrice(s: CatalogueItem, chargeAmount: number, cadence: string): boolean {
  if (priceBasis(s) !== 'set') return false
  if (chargeCadence(s) !== cadence) return false
  const p = cataloguePrice(s)
  if (p == null) return false
  return Math.abs(p - Number(chargeAmount)) >= 0.005
}

/**
 * Item codes for a set of invoice lines, keyed by service id. Returns an empty map when
 * sending codes is switched off, so callers can use it without checking the setting again.
 */
export function itemCodeMap(
  services: { id: string; item_code?: string | null }[] | null | undefined,
  sendCodes: boolean,
): Map<string, string> {
  const map = new Map<string, string>()
  if (!sendCodes) return map
  for (const s of services ?? []) {
    const code = normaliseItemCode(s.item_code)
    if (code && itemCodeProblem(code) === null) map.set(s.id, code)
  }
  return map
}

/** The setting is stored as text in app_settings. Only the exact word 'true' switches it on. */
export function sendItemCodesEnabled(settings: Record<string, string | null | undefined>): boolean {
  return (settings.xero_send_item_codes ?? '').trim().toLowerCase() === 'true'
}

/** Xero's reply when a line carries a code it does not know, made readable. */
export function explainXeroError(message: string): string {
  if (/item\s*code/i.test(message)) {
    return `${message} — Xero does not recognise an item code on this invoice. Add the item in Xero (Business → Products and services) with exactly the same code, or switch off "Send item codes to Xero" in Settings.`
  }
  return message
}
