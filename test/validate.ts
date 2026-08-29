#!/usr/bin/env bun
// Checks that what stripe-bench answers has the shape Stripe documents.
//
//   bun test/validate.ts                      # downloads the spec once, caches it
//   SPEC=/path/spec3.json bun test/validate.ts
//
// The README claims stripe-bench answers in the current Stripe shape. This is
// the check behind that claim. Without it the sentence is a promise; with it, a
// fact that fails loudly when it stops being true.
//
// Two directions are checked. Every field the specification marks required must
// be present, and every field that IS present must have the stated type and,
// where one is given, a value from the stated enum. Extra fields are tolerated
// and missing optional fields are not an error: stripe-bench serves five object
// types on purpose. A bench obliged to fill all 48 properties of a subscription
// would be stripe-mock, and stripe-mock is stateless.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SPEC_URL = "https://raw.githubusercontent.com/stripe/openapi/master/openapi/spec3.json";
const CACHE = join(import.meta.dir, ".spec3.json");
const BASE = Bun.env.BASE ?? "http://127.0.0.1:8420";

async function loadSpec(): Promise<any> {
  const given = Bun.env.SPEC;
  if (given) return JSON.parse(readFileSync(given, "utf8"));
  if (!existsSync(CACHE)) {
    console.log("downloading the Stripe OpenAPI specification once…");
    const res = await fetch(SPEC_URL);
    if (!res.ok) throw new Error(`spec download failed: ${res.status}`);
    writeFileSync(CACHE, await res.text());
  }
  return JSON.parse(readFileSync(CACHE, "utf8"));
}

type Fail = { object: string; path: string; problem: string };
const fails: Fail[] = [];
let checked = 0;

const typeOk = (v: unknown, t: string): boolean => {
  if (v === null) return true;
  switch (t) {
    case "string": return typeof v === "string";
    case "integer": return Number.isInteger(v);
    case "number": return typeof v === "number";
    case "boolean": return typeof v === "boolean";
    case "array": return Array.isArray(v);
    case "object": return typeof v === "object" && !Array.isArray(v);
    default: return true;
  }
};

function validate(schemas: any, name: string, value: any, path = name) {
  const schema = schemas[name];
  if (!schema) { fails.push({ object: name, path, problem: "no such schema in the specification" }); return; }
  checked++;
  for (const req of schema.required ?? []) {
    if (!(req in value)) fails.push({ object: name, path, problem: `required field missing: ${req}` });
  }
  for (const [key, val] of Object.entries(value)) {
    const prop: any = schema.properties?.[key];
    if (!prop) continue;
    const types: string[] = prop.type ? [prop.type].flat() : [];
    if (types.length && !types.some((t) => typeOk(val, t))) {
      fails.push({ object: name, path: `${path}.${key}`,
        problem: `expected ${types.join("|")}, got ${Array.isArray(val) ? "array" : typeof val}` });
    }
    if (prop.enum && val !== null && !prop.enum.includes(val)) {
      fails.push({ object: name, path: `${path}.${key}`, problem: `value "${val}" is not in the stated enum` });
    }
  }
}

const get = async (p: string) => (await fetch(BASE + p)).json();
const post = async (p: string, body: Record<string, string>) =>
  (await fetch(BASE + p, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  })).json();

const spec = await loadSpec();
const s = spec.components.schemas;
console.log(`specification ${spec.info.version} · bench at ${BASE}\n`);

const products = await get("/v1/products");
for (const p of products.data) validate(s, "product", p);

const prices = await get("/v1/prices");
for (const p of prices.data) validate(s, "price", p);

const customer = await post("/v1/customers", { name: "Schema Check", email: "check@example.com" });
validate(s, "customer", customer);

const first = products.data[0]?.id;
const second = products.data[1]?.id ?? first;
const sub = await post("/v1/subscriptions", {
  customer: customer.id, "items[0][price]": `price_${first}`, "items[0][quantity]": "2",
});
validate(s, "subscription", sub);
for (const item of sub.items.data) {
  validate(s, "subscription_item", item, "subscription.items[]");
  validate(s, "price", item.price, "subscription.items[].price");
}

const added = await post("/v1/subscription_items", { subscription: sub.id, price: `price_${second}` });
validate(s, "subscription_item", added, "subscription_item(added)");

const canceled = await fetch(`${BASE}/v1/subscriptions/${sub.id}`, { method: "DELETE" }).then((r) => r.json());
validate(s, "subscription", canceled, "subscription(canceled)");

console.log(`${checked} object(s) checked`);
if (fails.length) {
  const byObject = new Map<string, Fail[]>();
  for (const f of fails) byObject.set(f.object, [...(byObject.get(f.object) ?? []), f]);
  for (const [obj, listed] of byObject) {
    console.log(`\n${obj} — ${listed.length} problem(s)`);
    for (const f of listed.slice(0, 12)) console.log(`  ${f.path}: ${f.problem}`);
    if (listed.length > 12) console.log(`  … and ${listed.length - 12} more`);
  }
  console.log(`\n${fails.length} problem(s)`);
  process.exit(1);
}
console.log("no problems — every answered object matches the documented shape");
