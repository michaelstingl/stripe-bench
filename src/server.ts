#!/usr/bin/env bun
// stripe-bench: a stateful Stripe stand-in that speaks the current API shape.
//
//   bun src/server.ts --catalogue examples/catalogue.json
//
// Environment:
//   PORT            listen port (default 8420)
//   API_KEY         expected bearer/basic secret (default: any non-empty)
//   WEBHOOK_URL     where subscription events are delivered
//   WEBHOOK_SECRET  signing secret for those events (default whsec_bench)
//
// It implements the endpoints a billing integration actually touches, and
// answers an empty list for the rest. Invoices, taxes, Connect and payment
// processing are out of scope: this is a bench for testing YOUR code, not a
// reimplementation of Stripe.

import { readFileSync } from "node:fs";
import * as S from "./store.ts";
import { fire, deliveries } from "./webhooks.ts";

const args = process.argv.slice(2);
const argOf = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const PORT = Number(Bun.env.PORT ?? 8420);
const API_KEY = Bun.env.API_KEY ?? "";
const WEBHOOK_URL = Bun.env.WEBHOOK_URL ?? "";
const WEBHOOK_SECRET = Bun.env.WEBHOOK_SECRET ?? "whsec_bench";
const CATALOGUE = argOf("catalogue", "examples/catalogue.json");

const NOW = Math.floor(Date.now() / 1000);
S.load(JSON.parse(readFileSync(CATALOGUE, "utf8")), NOW);

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b, null, 2), { status, headers: { "content-type": "application/json" } });
const list = (data: unknown[]) => json({ object: "list", data, has_more: false, total_count: data.length });
const fail = (message: string, status = 400) =>
  json({ error: { message, type: "invalid_request_error" } }, status);

// Stripe accepts the secret as HTTP basic username or as a bearer token. Both
// are honoured, and an unset API_KEY accepts anything: a bench that refuses to
// start because of a credential is a bench nobody uses.
function authorised(req: Request) {
  if (!API_KEY) return true;
  const h = req.headers.get("authorization") ?? "";
  if (h.startsWith("Bearer ")) return h.slice(7) === API_KEY;
  if (h.startsWith("Basic ")) return atob(h.slice(6)).split(":")[0] === API_KEY;
  return false;
}

const form = async (req: Request) =>
  Object.fromEntries(new URLSearchParams(await req.text())) as Record<string, string>;

// Stripe encodes nested items as items[0][price]. Collect them back.
function itemsFrom(f: Record<string, string>) {
  const out: { price?: string; product?: string; quantity: number }[] = [];
  for (const [k, v] of Object.entries(f)) {
    const m = k.match(/^items\[(\d+)\]\[(price|product|quantity)\]$/);
    if (!m) continue;
    const i = Number(m[1]);
    out[i] ??= { quantity: 1 };
    if (m[2] === "quantity") out[i].quantity = Number(v) || 1;
    else (out[i] as any)[m[2]] = v;
  }
  return out.filter(Boolean);
}

const productOfPrice = (price?: string, product?: string) =>
  product ?? (price?.startsWith("price_") ? price.slice(6) : price);

Bun.serve({
  port: PORT,
  hostname: "0.0.0.0",
  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;

    if (p === "/_bench/deliveries") return json(deliveries);
    if (p === "/_bench/health") return json({ ok: true, products: S.products.size, customers: S.customers.size });

    if (!authorised(req)) return fail("Invalid API key", 401);

    // ---- products ----------------------------------------------------------
    let m = p.match(/^\/v1\/products\/([^/]+)$/);
    if (m) {
      const pr = S.products.get(m[1]);
      return pr ? json(S.productJson(pr)) : fail(`No such product: ${m[1]}`, 404);
    }
    if (p === "/v1/products" && req.method === "GET")
      return list([...S.products.values()].map(S.productJson));
    if (p === "/v1/products" && req.method === "POST") {
      const f = await form(req);
      const pid = f.id ?? S.id("prod");
      const metadata: Record<string, string> = {};
      for (const [k, v] of Object.entries(f)) {
        const mm = k.match(/^metadata\[(.+)\]$/);
        if (mm) metadata[mm[1]] = v;
      }
      S.products.set(pid, {
        id: pid, name: f.name ?? pid, metadata,
        price: { unit_amount: Number(f.unit_amount ?? 0), currency: f.currency ?? "eur", interval: "month" },
      });
      return json(S.productJson(S.products.get(pid)!));
    }

    // ---- prices ------------------------------------------------------------
    m = p.match(/^\/v1\/prices\/price_(.+)$/);
    if (m) {
      const price = S.priceOf(m[1]);
      return price ? json(price) : fail(`No such price: price_${m[1]}`, 404);
    }
    if (p === "/v1/prices" && req.method === "GET")
      return list([...S.products.keys()].map(S.priceOf));

    // ---- customers ---------------------------------------------------------
    m = p.match(/^\/v1\/customers\/([^/]+)$/);
    if (m && req.method === "GET") {
      const c = S.customers.get(m[1]);
      return c ? json(S.customerJson(c)) : fail(`No such customer: ${m[1]}`, 404);
    }
    if (m && req.method === "POST") {
      const c = S.customers.get(m[1]);
      if (!c) return fail(`No such customer: ${m[1]}`, 404);
      const f = await form(req);
      if (f.name) c.name = f.name;
      if (f.email) c.email = f.email;
      return json(S.customerJson(c));
    }
    if (m && req.method === "DELETE") {
      S.customers.delete(m[1]);
      return json({ id: m[1], object: "customer", deleted: true });
    }
    if (p === "/v1/customers" && req.method === "GET")
      return list([...S.customers.values()].map(S.customerJson));
    if (p === "/v1/customers" && req.method === "POST") {
      const f = await form(req);
      const cid = f.id ?? S.id("cus");
      S.customers.set(cid, {
        id: cid, name: f.name ?? "", email: f.email ?? "", metadata: {}, created: NOW,
      });
      return json(S.customerJson(S.customers.get(cid)!));
    }

    // ---- subscriptions -----------------------------------------------------
    m = p.match(/^\/v1\/subscriptions\/([^/]+)$/);
    if (m && req.method === "GET") {
      const s = S.subscriptions.get(m[1]);
      return s ? json(S.subscriptionJson(s)) : fail("No such subscription", 404);
    }
    if (m && req.method === "DELETE") {
      const s = S.subscriptions.get(m[1]);
      if (!s) return fail("No such subscription", 404);
      s.status = "canceled";
      await fire(WEBHOOK_URL, WEBHOOK_SECRET, "customer.subscription.deleted", S.subscriptionJson(s));
      return json(S.subscriptionJson(s));
    }
    if (p === "/v1/subscriptions" && req.method === "GET") {
      const cid = url.searchParams.get("customer");
      const all = [...S.subscriptions.values()].filter((s) => !cid || s.customer === cid);
      return list(all.map(S.subscriptionJson));
    }
    if (p === "/v1/subscriptions" && req.method === "POST") {
      const f = await form(req);
      if (!S.customers.has(f.customer)) return fail(`No such customer: ${f.customer}`, 404);
      const items = itemsFrom(f).map((i) => ({
        id: S.id("si"), product: productOfPrice(i.price, i.product)!, quantity: i.quantity,
      }));
      if (!items.length) return fail("A subscription needs at least one item");
      const sid = f.id ?? S.id("sub");
      const metadata: Record<string, string> = {};
      for (const [k, v] of Object.entries(f)) {
        const mm = k.match(/^metadata\[(.+)\]$/);
        if (mm) metadata[mm[1]] = v;
      }
      S.subscriptions.set(sid, {
        id: sid, customer: f.customer, status: "active", items, metadata, created: NOW,
      });
      await fire(WEBHOOK_URL, WEBHOOK_SECRET, "customer.subscription.created",
        S.subscriptionJson(S.subscriptions.get(sid)!));
      return json(S.subscriptionJson(S.subscriptions.get(sid)!));
    }

    // ---- subscription items ------------------------------------------------
    if (p === "/v1/subscription_items" && req.method === "POST") {
      const f = await form(req);
      const s = S.subscriptions.get(f.subscription);
      if (!s) return fail("No such subscription", 404);
      const before = S.subscriptionJson(s);
      s.items.push({
        id: S.id("si"), product: productOfPrice(f.price, f.product)!,
        quantity: Number(f.quantity ?? 1),
      });
      await fire(WEBHOOK_URL, WEBHOOK_SECRET, "customer.subscription.updated",
        S.subscriptionJson(s), { items: before.items });
      return json(S.subscriptionJson(s).items.data.at(-1));
    }
    m = p.match(/^\/v1\/subscription_items\/([^/]+)$/);
    if (m && req.method === "DELETE") {
      for (const s of S.subscriptions.values()) {
        const idx = s.items.findIndex((i) => i.id === m![1]);
        if (idx < 0) continue;
        const before = S.subscriptionJson(s);
        s.items.splice(idx, 1);
        await fire(WEBHOOK_URL, WEBHOOK_SECRET, "customer.subscription.updated",
          S.subscriptionJson(s), { items: before.items });
        return json({ id: m![1], object: "subscription_item", deleted: true });
      }
      return fail("No such subscription item", 404);
    }

    // Everything else: an empty list. Honest, and enough for code that only
    // wants to know there are no invoices rather than pretending there are.
    return list([]);
  },
});

console.log(`stripe-bench on :${PORT}`);
console.log(`  catalogue     ${CATALOGUE} — ${S.products.size} product(s), ${S.customers.size} customer(s)`);
console.log(`  webhooks      ${WEBHOOK_URL || "not configured"}`);
