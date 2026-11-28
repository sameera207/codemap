export function sendReceipt(customerId: string, amount: string) {
  return `${customerId} paid ${amount}`;
}
