import type { checkout } from "../orders/checkout.js";

export type Checkout = typeof checkout;
export const formatMoney = (cents: number) => `$${(cents / 100).toFixed(2)}`;
