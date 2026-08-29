// Outgoing webhooks, signed the way Stripe signs them: HMAC-SHA256 over
// "<timestamp>.<payload>", sent as `Stripe-Signature: t=…,v1=…`. A receiver
// verifying with any Stripe library accepts it, which is the whole point —
// the code under test stays unmodified.

import { createHmac } from "node:crypto";

export type Delivery = {
  at: number; type: string; status: number | string; id: string;
};

export const deliveries: Delivery[] = [];

export async function fire(
  url: string, secret: string, type: string, object: unknown,
  previous?: unknown,
) {
  if (!url) return;
  const now = Math.floor(Date.now() / 1000);
  const event = {
    id: `evt_${now}${Math.floor(Math.random() * 1e4)}`,
    object: "event", api_version: "2024-06-20", created: now, livemode: false,
    type,
    data: previous ? { object, previous_attributes: previous } : { object },
  };
  const payload = JSON.stringify(event);
  const v1 = createHmac("sha256", secret).update(`${now}.${payload}`).digest("hex");

  let status: number | string = "unreachable";
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": `t=${now},v1=${v1}` },
      body: payload,
    });
    status = res.status;
  } catch (e) {
    status = e instanceof Error ? e.message.slice(0, 60) : "error";
  }
  deliveries.unshift({ at: now, type, status, id: event.id });
  deliveries.length = Math.min(deliveries.length, 50);
  return status;
}
