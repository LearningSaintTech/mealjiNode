/**
 * Demo order runner for the store review account (common/demoMode.js).
 *
 * Demo orders and plan meals never reach the kitchen desk or a rider, so this
 * job plays the kitchen's and the rider's part: it moves them through the real
 * status flow (same transitions, notifications and tracking screens as a normal
 * order) on a short clock, so a reviewer can follow tracking to "Delivered".
 * Nothing is cooked or delivered. Runs every minute.
 */
import { logger } from "../../config/logger.js";
import { runDemoIf } from "../../common/demoMode.js";
import { Order } from "./order.model.js";
import { transition } from "./order.service.js";

const BY = { role: "system", name: "Demo kitchen" };
const NOTE = "Demo order for the store review account (not cooked or delivered)";

// [from, to, actor, minutes after the order is placed]
const DELIVERY_STEPS = [
  ["placed", "accepted", "system", 1],
  ["accepted", "preparing", "admin", 2],
  ["preparing", "ready", "system", 5],
  ["ready", "dispatched", "system", 6],
  ["dispatched", "delivered", "system", 9],
];
const PICKUP_STEPS = [
  ["placed", "accepted", "system", 1],
  ["accepted", "preparing", "admin", 2],
  ["preparing", "ready", "system", 5],
  ["ready", "delivered", "system", 8],
];

// Plan meals: out for delivery 20 min after the cutoff locked them, delivered 10 min later.
const MEAL_DISPATCH_AFTER_MIN = 20;
const MEAL_DELIVER_AFTER_MIN = 10;

/** The minute count runs from when the order is due to start (now, or a scheduled slot). */
function startOf(order) {
  const placed = new Date(order.placedAt || order.createdAt).getTime();
  if (!order.scheduledFor) return placed;
  const lead = (order.etaMinutes || 30) * 60_000;
  return Math.max(placed, new Date(order.scheduledFor).getTime() - lead);
}

export async function runDemoOrders(now = new Date()) {
  let moved = 0;
  const orders = await Order.find({ isDemo: true, status: { $in: ["placed", "accepted", "preparing", "ready", "dispatched"] } }).limit(50).lean();
  for (const order of orders) {
    const steps = order.deliveryMode === "pickup" ? PICKUP_STEPS : DELIVERY_STEPS;
    const step = steps.find(([from]) => from === order.status);
    if (!step) continue;
    const [, to, actor, afterMin] = step;
    if (now.getTime() - startOf(order) < afterMin * 60_000) continue;
    try {
      await runDemoIf(true, () => transition(order._id, to, { actor, by: BY, note: NOTE }));
      moved += 1;
    } catch (err) {
      logger.warn({ err: err.message, orderId: String(order._id), to }, "Demo order step failed; retried next run");
    }
  }

  const { MealSelection } = await import("../subscription/subscription.model.js");
  const { kitchenMealAction } = await import("../subscription/mealplan.service.js");
  const meals = await MealSelection.find({ isDemo: true, status: { $in: ["locked", "out_for_delivery"] } }).limit(50).lean();
  for (const meal of meals) {
    const last = meal.timeline?.length ? new Date(meal.timeline[meal.timeline.length - 1].at).getTime() : new Date(meal.cutoffAt || meal.updatedAt).getTime();
    const waitedMin = (now.getTime() - last) / 60_000;
    const action = meal.status === "locked" ? (waitedMin >= MEAL_DISPATCH_AFTER_MIN ? "dispatch" : null) : (waitedMin >= MEAL_DELIVER_AFTER_MIN ? "deliver" : null);
    if (!action) continue;
    try {
      await runDemoIf(true, () => kitchenMealAction(meal.kitchen, meal._id, action));
      moved += 1;
    } catch (err) {
      logger.warn({ err: err.message, mealId: String(meal._id), action }, "Demo meal step failed; retried next run");
    }
  }
  return moved;
}
