import Stripe from "stripe";
import { formatMoney } from "../shared/money.js";

export async function charge(customerId: string, amountCents: number, idempotencyKey?: string) {
  return { chargeId: `${customerId}:${formatMoney(amountCents)}:${idempotencyKey ?? ""}`, status: "ok", client: Stripe };
}
