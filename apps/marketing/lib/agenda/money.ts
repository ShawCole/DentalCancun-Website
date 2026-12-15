/** Deposit amounts. Older appointments saved `usd`; new ones save `amount` + `currency` (MXN by default). */
export interface DepositMoney { amount?: number; currency?: string; usd?: number }

export const money = (amount: number, currency = "mxn") => `${currency.toUpperCase()} $${amount.toLocaleString("en-US")}`;

export function depositLabel(d?: DepositMoney | null) {
    if (!d) return "";
    return d.amount != null ? money(d.amount, d.currency || "mxn") : money(d.usd ?? 0, "usd");
}
