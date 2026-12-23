// This month's revenue for Costs & margin, from /analytics/home and the
// 12 month series. Shopify plans bill in USD; card plans bill in the brand's
// own currency. The total is in USD, like the costs it is set against, and
// there is no exchange rate to trust here, so money in another currency is
// listed beside the total and never added to it.
export function monthlyRevenue(home, series) {
  const r = home?.revenue || {};
  const plans = [{ currency: "USD", mrr: r.mrr || 0, brands: r.payingBrands || 0 }];
  for (const c of r.card?.byCurrency || []) {
    if (!c.mrr && !c.payingBrands) continue;
    const same = plans.find((p) => p.currency === c.currency);
    if (same) {
      same.mrr += c.mrr;
      same.brands += c.payingBrands;
    } else {
      plans.push({ currency: c.currency, mrr: c.mrr, brands: c.payingBrands });
    }
  }
  // The home figure is every order ever; the last month of the series is this month.
  const commission = {
    amount: series?.buckets?.at(-1)?.commission || 0,
    currency: home?.marketplace?.gmvCurrency || "USD",
  };
  const other = {};
  const add = (currency, amount) => { if (amount) other[currency] = (other[currency] || 0) + amount; };
  for (const p of plans.slice(1)) add(p.currency, p.mrr);
  if (commission.currency !== "USD") add(commission.currency, commission.amount);
  return {
    plans,
    commission,
    payingBrands: plans.reduce((a, p) => a + p.brands, 0),
    totalUsd: Math.round((plans[0].mrr + (commission.currency === "USD" ? commission.amount : 0)) * 100) / 100,
    notInUsd: Object.entries(other).map(([currency, amount]) => ({ currency, amount })),
  };
}
