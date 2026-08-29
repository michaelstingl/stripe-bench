// The state. Everything stripe-bench knows lives here, in memory, and is loaded
// from a catalogue file at startup.
//
// Objects are returned in the CURRENT Stripe shape: a subscription item carries
// `price`, and `price` carries `product` and `recurring`. That is the one thing
// the existing fakes get wrong — stripe-mock is stateless, and localstripe still
// speaks the Plans generation that Stripe superseded with Prices in 2020.

export type Money = { unit_amount: number; currency: string; interval: string };
export type Product = { id: string; name: string; metadata: Record<string, string>; price: Money };
export type Item = { id: string; product: string; quantity: number };
export type Subscription = { id: string; customer: string; status: string; items: Item[]; metadata: Record<string, string>; created: number };
export type Customer = { id: string; name: string; email: string; metadata: Record<string, string>; created: number };

let created = Math.floor(Date.now() / 1000);
export const setCreated = (t: number) => { created = t; };
let seq = 0;
export const id = (prefix: string) => `${prefix}_${(++seq).toString(36)}${Date.now().toString(36).slice(-6)}`;

export const products = new Map<string, Product>();
export const customers = new Map<string, Customer>();
export const subscriptions = new Map<string, Subscription>();

export function load(catalogue: any, now: number) {
  created = now;
  for (const p of catalogue.products ?? []) {
    products.set(p.id, {
      id: p.id, name: p.name, metadata: p.metadata ?? {},
      price: { unit_amount: 0, currency: "eur", interval: "month", ...(p.price ?? {}) },
    });
  }
  for (const c of catalogue.customers ?? []) {
    customers.set(c.id, {
      id: c.id, name: c.name ?? "", email: c.email ?? "",
      metadata: c.metadata ?? {}, created: now,
    });
    for (const s of c.subscriptions ?? []) {
      subscriptions.set(s.id, {
        id: s.id, customer: c.id, status: s.status ?? "active",
        metadata: s.metadata ?? {}, created: now,
        items: (s.items ?? []).map((i: any) => ({
          id: id("si"), product: i.product, quantity: i.quantity ?? 1,
        })),
      });
    }
  }
}

// ---- serialisation, in the shape a current Stripe client expects ------------

export const priceOf = (productId: string) => {
  const p = products.get(productId);
  if (!p) return null;
  return {
    id: `price_${productId}`, object: "price", product: productId,
    active: true, billing_scheme: "per_unit", created: created,
    currency: p.price.currency, unit_amount: p.price.unit_amount,
    unit_amount_decimal: String(p.price.unit_amount),
    recurring: {
      interval: p.price.interval, interval_count: 1,
      usage_type: "licensed", meter: null, trial_period_days: null,
    },
    type: "recurring", tax_behavior: "unspecified", nickname: null,
    lookup_key: null, custom_unit_amount: null, tiers_mode: null,
    transform_quantity: null, metadata: p.metadata, livemode: false,
  };
};

export const productJson = (p: Product) => ({
  id: p.id, object: "product", name: p.name, active: true,
  created: created, updated: created, images: [], marketing_features: [],
  description: null, default_price: `price_${p.id}`, shippable: null,
  statement_descriptor: null, tax_code: null, unit_label: null, url: null,
  type: "service", package_dimensions: null,
  metadata: p.metadata, livemode: false,
});

export const customerJson = (c: Customer) => ({
  id: c.id, object: "customer", name: c.name, email: c.email,
  created: c.created, currency: "eur", balance: 0, delinquent: false,
  description: null, discount: null, invoice_prefix: c.id.slice(-8).toUpperCase(),
  invoice_settings: { custom_fields: null, default_payment_method: null,
    footer: null, rendering_options: null },
  default_source: null, shipping: null, address: null, phone: null,
  preferred_locales: [], tax_exempt: "none", next_invoice_sequence: 1,
  test_clock: null, metadata: c.metadata, livemode: false,
});

export const subscriptionJson = (s: Subscription) => ({
  id: s.id, object: "subscription", customer: s.customer, status: s.status,
  created: s.created, start_date: s.created, currency: "eur",
  current_period_start: s.created, current_period_end: s.created + 2592000,
  billing_cycle_anchor: s.created, cancel_at_period_end: false,
  collection_method: "charge_automatically", billing_mode: { type: "classic" },
  billing_schedules: [], discounts: [],
  automatic_tax: { enabled: false, disabled_reason: null, liability: null },
  invoice_settings: { account_tax_ids: null, issuer: { type: "self" } },
  cancel_at: null, canceled_at: s.status === "canceled" ? s.created : null,
  ended_at: null, trial_start: null, trial_end: null, latest_invoice: null,
  default_payment_method: null, description: null,
  metadata: s.metadata, livemode: false,
  items: {
    object: "list", has_more: false,
    data: s.items.map((i) => ({
      id: i.id, object: "subscription_item", quantity: i.quantity,
      created: s.created, subscription: s.id,
      current_period_start: s.created, current_period_end: s.created + 2592000,
      discounts: [], tax_rates: [],
      price: priceOf(i.product), metadata: {},
    })),
  },
});
