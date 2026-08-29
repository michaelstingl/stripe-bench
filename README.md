# stripe-bench

A stateful Stripe stand-in for testing your own billing code. It keeps what you create, signs the webhooks it sends, and answers in the **current** Stripe shape: a subscription item carries `price`, and `price` carries `product` and `recurring`.

Released under the MIT licence.

## Why another one

Two fakes already exist, and both stop short for this use.

**stripe-mock**, the official one, is stateless. It answers every request from the same OpenAPI fixture, so a customer page shows the same subscription for every customer no matter what was ordered. It is built to exercise a client library, not to stand in for an account.

**localstripe** is stateful and mature, but it speaks the Plans generation. `/v1/prices` returns 404, and a subscription item carries `plan` rather than `price`. Stripe introduced Prices in 2020 and returns both fields for compatibility; localstripe returns only the old one. Code written against a current SDK reads `item.price.product` and finds nothing. The gap is [issue #160](https://github.com/adrienverge/localstripe/issues/160), open since October 2020.

stripe-bench takes the narrow path: state, current shape, signed webhooks, and nothing else.

## Run it

```bash
bun src/server.ts --catalogue examples/catalogue.json
```

```
PORT            listen port, default 8420
API_KEY         expected secret; unset accepts anything
WEBHOOK_URL     where subscription events are delivered
WEBHOOK_SECRET  signing secret, default whsec_bench
```

The catalogue is a file rather than fixtures baked into the binary, because a bench is only useful when it holds *your* products with *your* metadata keys. See `examples/catalogue.json`.

## What it implements

Products, prices, customers, subscriptions and subscription items — read and write. Creating, changing or cancelling a subscription delivers a signed `customer.subscription.created|updated|deleted`, with `previous_attributes` on updates.

Everything else answers with an empty list. Invoices, taxes, payment processing and Connect are out of scope. A bench that pretends to have invoices puts a stranger's data on your page; an empty list tells the truth.

## Webhooks

Signed as Stripe signs them: HMAC-SHA256 over `<timestamp>.<payload>`, sent as `Stripe-Signature: t=…,v1=…`. Any Stripe library verifies it, so the code under test needs no change.

```bash
curl -s localhost:8420/_bench/deliveries    # what was sent, and what answered
```

## Two endpoints that are not Stripe

`GET /_bench/health` — object counts, for a container readiness check.
`GET /_bench/deliveries` — the last 50 webhook deliveries with their response status.

## Metadata is yours

Whatever you put in a product's `metadata` comes back unchanged. If your code reads its own conventions out of Stripe metadata, this is where you exercise that logic without touching a real account.

## Limitations

No proration, no billing cycles, no invoices, no payment methods, no Connect. State lives in memory and starts from the catalogue on every launch, which makes runs reproducible and makes persistence somebody else's problem.
