import { charge } from "../payments/charge.js";
import { sendReceipt } from "../notifications/email.js";
import { formatMoney } from "../shared/money.js";
import Stripe from "stripe";

export async function checkout(customerId: string, amountCents: number) {
  const result = await charge(customerId, amountCents);
  sendReceipt(customerId, formatMoney(amountCents));
  return { result, stripe: Stripe };
}
