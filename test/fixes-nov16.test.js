import { test } from "node:test";
import assert from "node:assert/strict";
import { addMonths, pauseDates } from "../src/modules/subscription/subscription.rules.js";
import { cancellationView } from "../src/modules/order/order.service.js";

test("pause months are calendar months", () => {
  for (const [months, resumesOn] of [[1, "2026-12-18"], [2, "2027-01-18"], [3, "2027-02-18"]]) {
    assert.equal(pauseDates({ months, startsMode: "cycle_end", currentPeriodEnd: "2026-11-17", today: "2026-11-16" }).resumesOn, resumesOn);
  }
  assert.equal(addMonths("2026-10-31", 1), "2026-11-30");
  assert.equal(addMonths("2027-01-31", 1), "2027-02-28");
  assert.equal(addMonths("2026-12-15", 2), "2027-02-15");
});

test("cancel text names the reason and the money for the push", () => {
  const v = cancellationView({ status: "cancelled", cancellation: { by: "kitchen", reason: "Butter Naan sold out for today" }, paymentMethod: "cod", paymentStatus: "cod_pending", bill: { grandTotalPaise: 13016 } });
  assert.equal(`${v.title} ${v.moneyText}`, "The kitchen couldn't take this order: Butter Naan sold out for today. No payment was taken for this order.");
});
