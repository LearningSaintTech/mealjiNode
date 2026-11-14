import assert from "node:assert/strict";
import { test } from "node:test";

const { jobUpdateForOrderStatus } = await import("../src/modules/delivery/delivery.service.js");

test("kitchen-run delivery closes when the kitchen marks the order delivered", () => {
  for (const jobStatus of ["pending", "booked", "assigned", "picked_up"]) {
    assert.equal(jobUpdateForOrderStatus({ to: "delivered", jobStatus, managedByKitchen: true })?.status, "delivered");
  }
});

test("kitchen-run delivery counts as picked up when the order is dispatched", () => {
  assert.deepEqual(jobUpdateForOrderStatus({ to: "dispatched", jobStatus: "booked", managedByKitchen: true }), { status: "picked_up", pickedUp: true, note: "Order dispatched" });
  assert.equal(jobUpdateForOrderStatus({ to: "dispatched", jobStatus: "picked_up", managedByKitchen: true }), null);
});

test("partner deliveries and closed jobs are left alone", () => {
  assert.equal(jobUpdateForOrderStatus({ to: "delivered", jobStatus: "assigned", managedByKitchen: false }), null);
  assert.equal(jobUpdateForOrderStatus({ to: "delivered", jobStatus: "cancelled", managedByKitchen: true }), null);
  assert.equal(jobUpdateForOrderStatus({ to: "delivered", jobStatus: "delivered", managedByKitchen: true }), null);
  assert.equal(jobUpdateForOrderStatus({ to: "ready", jobStatus: "booked", managedByKitchen: true }), null);
});
