import { test } from "node:test";
import assert from "node:assert/strict";
import { monthlyRevenue } from "../../src/lib/monthlyRevenue.js";

const home = (card, extra = {}) => ({
  revenue: { mrr: 165.83, payingBrands: 1, card },
  marketplace: { gmvCurrency: "GBP", commissionPaid: 24.6 }, ...extra,
});
const series = { buckets: [{ commission: 12.6 }, { commission: 0 }] };

test("card plans in dollars join the total, other currencies stay beside it", () => {
  const got = monthlyRevenue(home({ byCurrency: [
    { currency: "GBP", mrr: 297, payingBrands: 3 }, { currency: "USD", mrr: 99, payingBrands: 1 },
  ] }), series);
  assert.equal(got.totalUsd, 264.83);
  assert.equal(got.payingBrands, 5);
  assert.deepEqual(got.notInUsd, [{ currency: "GBP", amount: 297 }]);
});

test("commission is this month's, not every order ever, and pounds are not added as dollars", () => {
  assert.equal(monthlyRevenue(home(null), series).commission.amount, 0);
  const got = monthlyRevenue(home(null), { buckets: [{ commission: 5 }] });
  assert.equal(got.totalUsd, 165.83);
  assert.deepEqual(got.notInUsd, [{ currency: "GBP", amount: 5 }]);
});

test("a currency with only trials is not shown, and missing data is zero", () => {
  const got = monthlyRevenue(home({ byCurrency: [{ currency: "GBP", mrr: 0, payingBrands: 0, pipelineMrr: 297 }] }), series);
  assert.equal(got.plans.length, 1);
  assert.equal(monthlyRevenue(null, null).totalUsd, 0);
});
