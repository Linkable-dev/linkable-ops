// This month's revenue for Costs & margin, from /analytics/home. Shopify plans
// bill in USD; card plans bill in the brand's own currency. The total is in
// USD, like the costs it is set against, and there is no exchange rate to
// trust here, so money in another currency is listed beside the total and
// never added to it. Commission on creator sales is left out: brands pay it to
// the creators, none of it is Linkable's.
export function monthlyRevenue(home) {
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
  return {
    plans,
    payingBrands: plans.reduce((a, p) => a + p.brands, 0),
    totalUsd: Math.round(plans[0].mrr * 100) / 100,
    notInUsd: plans.slice(1).filter((p) => p.mrr).map((p) => ({ currency: p.currency, amount: p.mrr })),
  };
}
