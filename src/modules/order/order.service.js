import mongoose from "mongoose";
import { AppError } from "../../common/errors/AppError.js";
import { maskPhone } from "../../common/phone.util.js";
import { objectId } from "../../common/http.js";
import { nextSequence } from "../../common/sequence.js";
import { escapeRegex } from "../../common/text.util.js";
import { istDateKey, istDateTime, addIstDays } from "../../common/time.js";
import { withTransaction } from "../../config/database.js";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { publishEvent, publishEventSafe } from "../../events/eventBus.js";
import { createGatewayOrder } from "../../infrastructure/payments/gateway.js";
import { acquireLock, releaseLock, storeGetOptional, storeSet } from "../../infrastructure/redisStore.js";
import { roadRoute } from "../../infrastructure/googleMaps.service.js";
import { distanceKm } from "../../common/geo.js";
import { publish } from "../../realtime/hub.js";
import { Address, addressSnapshot, displayLabel } from "../address/address.model.js";
import { buildCart } from "../cart/cart.service.js";
import { Cart } from "../cart/cart.model.js";
import { KitchenDish } from "../catalog/catalog.model.js";
import { kitchenMenu, releaseStock, reserveStock, toDish } from "../catalog/catalog.service.js";
import { Coupon } from "../coupon/coupon.model.js";
import { releaseRedemption, reserveRedemption } from "../coupon/coupon.service.js";
import { Kitchen } from "../kitchen/kitchen.model.js";
import { Payment } from "../payment/payment.model.js";
import { refundSpentPoints, spendPoints } from "../rewards/ledger.service.js";
import { resolveSetting } from "../settings/settings.service.js";
import { User } from "../user/user.model.js";
import { Order } from "./order.model.js";
import { ACTIVE_STATUSES, STATUS_LABELS, allowedFor, customerCanCancel, kitchenActions } from "./order.states.js";
import { partnerRunsDelivery, riderCallable } from "../delivery/delivery.service.js";
import { riderCard, trackingFields } from "../delivery/rider.view.js";
import { isDemo } from "../../common/demoMode.js";

// ------------------------------------------------------------------ views

function stepsView(order) {
  return (order.kitchenSteps || []).map((step) => ({ key: step.key, label: step.label, state: step.state, at: step.at, time: step.at ? istTime(step.at) : null }));
}

// “Right now: …” on Order status before / after the kitchen's own steps.
const ACTIVITY_TEXT = {
  payment_pending: "Waiting for your payment.",
  placed: "Waiting for the kitchen to accept your order.",
  accepted: "The kitchen has your order and is getting started.",
  ready: "Packed and waiting for the rider.",
  dispatched: "Your rider is on the way.",
  delivered: "Delivered. Enjoy your meal!",
  cancelled: "This order was cancelled.",
};

/**
 * The Live Kitchen list as the app draws it: “Order received” → the kitchen's
 * own steps → “Rider heading out” (or “Ready for pickup”), each with “9:04 PM”,
 * “Now” for the current one, and done / active / pending.
 */
function liveSteps(order) {
  const at = (status) => (order.statusHistory || []).find((entry) => entry.status === status)?.at || null;
  const received = at("placed") || order.placedAt || order.createdAt;
  const steps = [{ key: "received", label: "Order received", state: "done", at: received }];
  const kitchen = order.kitchenSteps || [];
  const kitchenDone = ["ready", "dispatched", "delivered"].includes(order.status);
  for (const step of kitchen) steps.push({ key: step.key, label: step.label, state: kitchenDone ? "done" : step.state, at: step.at });
  const pickup = order.deliveryMode === "pickup";
  const lastKey = pickup ? "ready" : "dispatched";
  const last = at(lastKey);
  steps.push({ key: lastKey, label: pickup ? "Ready for pickup" : "Rider heading out", state: last ? (order.status === lastKey ? "active" : "done") : "pending", at: last });
  if (!kitchen.length && !["ready", "dispatched", "delivered"].includes(order.status)) steps[0].state = order.status === "placed" ? "active" : "done";
  return steps.map((step) => ({ ...step, timeLabel: step.state === "active" ? "Now" : step.at ? istTime(step.at) : null }));
}

const PAYMENT_LABELS = { upi: "UPI", card: "Card", netbanking: "Net Banking", wallet: "Wallet", cod: "Cash on Delivery" };
const IST_LABEL = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
const IST_TIME = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true });
const istLabel = (date) => (date ? IST_LABEL.format(new Date(date)).replace(/\bam\b/, "AM").replace(/\bpm\b/, "PM") : null);
const istTime = (date) => (date ? IST_TIME.format(new Date(date)).replace(/\bam\b/, "AM").replace(/\bpm\b/, "PM") : null);

// Order delivered screen: the feedback chips; Cancel order: the reasons sheet.
export const RATING_TAGS = ["Delicious", "Fresh", "Warm", "On time", "Would reorder"];
/**
 * Why an order was cancelled and what happens to the money, in the customer's words. The
 * same text on Order Details and Live Kitchen (refund timing matches the refund notification).
 */
export function cancellationView(order) {
  if (order.status !== "cancelled") return null;
  const by = order.cancellation?.by || "system";
  const reason = order.cancellation?.reason || null;
  const who = {
    customer: "You cancelled this order",
    kitchen: "The kitchen couldn't take this order",
    admin: "Meal Ji cancelled this order",
    system: "This order was cancelled automatically",
  }[by] || "This order was cancelled";
  const total = order.bill?.grandTotalPaise ?? 0;
  const rupees = (paise) => `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
  let moneyText;
  if (["pending", "failed", "cod_pending"].includes(order.paymentStatus) || (order.paymentMethod === "cod" && order.paymentStatus !== "cod_collected")) {
    moneyText = "No payment was taken for this order.";
  } else if ((order.refundedPaise || 0) > 0 || ["refunded", "partially_refunded"].includes(order.paymentStatus)) {
    moneyText = `Refund of ${rupees(order.refundedPaise || total)} started. It may take 5-7 working days to reach your account.`;
  } else {
    moneyText = `Your refund of ${rupees(total)} will be started shortly. It may take 5-7 working days to reach your account.`;
  }
  return {
    by,
    reason,
    note: order.cancellation?.note || null,
    // Always ends in a full stop: the app shows it followed by moneyText.
    title: reason ? `${who}: ${reason}${/[.!?]$/.test(reason) ? "" : "."}` : `${who}.`,
    moneyText,
  };
}

export const CANCEL_REASONS = ["Ordered by mistake", "Taking too long", "Changed my mind", "Wrong address", "Other"];

/** “Today”, “Yesterday”, “4 days ago”, “Last week”, “2 weeks ago”, else the date (IST days). */
function relativeDay(date, now = new Date()) {
  if (!date) return null;
  const day = (value) => Math.floor((new Date(value).getTime() + 330 * 60_000) / 86_400_000);
  const diff = day(now) - day(date);
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff < 7) return `${diff} days ago`;
  if (diff < 14) return "Last week";
  if (diff < 31) return `${Math.floor(diff / 7)} weeks ago`;
  return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }).format(new Date(date));
}

/**
 * Rider card on Tracking: name, photo, “4.9 (1,240 deliveries)”, vehicle and
 * Call. The number is given only while the rider is on the way to the customer.
 */
function riderView(order) {
  return riderCard(order.rider, { onTheWay: order.status === "dispatched" });
}

/** “Butter chicken bowl + butter naan” (2 items), “Dal ramen, gulab cheesecake +2 more”. */
function itemsTitle(items = []) {
  const names = items.map((item) => (item.qty > 1 ? `${item.name} x ${item.qty}` : item.name));
  if (names.length <= 2) return names.join(" + ");
  return `${names.slice(0, 2).join(", ")} +${names.length - 2} more`;
}

/** “2 min early” / “5 min late” / “On time” against the promised time. */
function punctuality(order) {
  if (!order.deliveredAt || !order.estimatedDeliveryAt) return null;
  const minutes = Math.round((new Date(order.estimatedDeliveryAt) - new Date(order.deliveredAt)) / 60_000);
  if (minutes >= 1) return `${minutes} min early`;
  if (minutes <= -1) return `${-minutes} min late`;
  return "On time";
}

/** “Large • Extra Butter Jeera Rice • + Complete Meal”, or “Regular”. */
function itemOptionsText(item) {
  const parts = [item.portion?.label, ...(item.options || []).map((option) => option.name), item.mealUpgrade?.label ? `+ ${item.mealUpgrade.label}` : null].filter(Boolean);
  return parts.length ? parts.join(" • ") : "Regular";
}

/**
 * The 4-step bar on Order confirmed / tracking: Order confirmed → Preparing
 * your food → Out for delivery → Delivered (pickup: Ready for pickup → Picked up).
 */
function progressOf(order) {
  const pickup = order.deliveryMode === "pickup";
  const steps = [
    { key: "confirmed", label: "Order confirmed", at: order.placedAt },
    { key: "preparing", label: "Preparing your food", at: order.acceptedAt },
    { key: pickup ? "ready" : "out_for_delivery", label: pickup ? "Ready for pickup" : "Out for delivery", at: pickup ? order.readyAt : order.dispatchedAt },
    { key: "delivered", label: pickup ? "Picked up" : "Delivered", at: order.deliveredAt },
  ];
  const reached = { payment_pending: -1, payment_failed: -1, placed: 0, accepted: 1, preparing: 1, ready: pickup ? 2 : 1, dispatched: 2, delivered: 3, cancelled: -1 }[order.status] ?? -1;
  return steps.map((step, index) => ({
    ...step,
    time: istTime(step.at),
    state: order.status === "cancelled" ? "cancelled" : index < reached || order.status === "delivered" ? "done" : index === reached ? (index === 0 && order.status === "placed" ? "done" : "active") : "pending",
  }));
}

export function toOrder(order, { view = "customer" } = {}) {
  const paid = ["paid", "partially_refunded", "refunded", "cod_collected"].includes(order.paymentStatus);
  const base = {
    orderId: String(order._id),
    orderNumber: order.orderNumber,
    status: order.status,
    // A cancelled paid order says where the money is (past orders list, Order Details).
    statusLabel: order.status === "cancelled" && order.paymentStatus === "refunded" ? "Cancelled · Refunded"
      : order.status === "cancelled" && ((order.refundedPaise || 0) > 0 || order.paymentStatus === "partially_refunded") ? "Cancelled · Refund started"
      : STATUS_LABELS[order.status] || order.status,
    kitchen: { kitchenId: String(order.kitchen?._id || order.kitchen), name: order.kitchenName },
    items: (order.items || []).map((item) => ({
      lineId: item.lineId,
      kind: item.kind,
      dishId: item.dish ? String(item.dish) : null,
      comboId: item.combo ? String(item.combo) : null,
      name: item.name,
      imageUrl: item.imageUrl || null,
      isVeg: item.isVeg !== false,
      qty: item.qty,
      portion: item.portion || null,
      mealUpgrade: item.mealUpgrade || null,
      options: item.options || [],
      specialInstructions: item.specialInstructions || null,
      unitPricePaise: item.unitPricePaise,
      totalPaise: item.totalPaise,
      optionsText: itemOptionsText(item),
    })),
    itemCount: (order.items || []).reduce((sum, item) => sum + item.qty, 0),
    // Ready-to-show text for Order confirmed (times in IST).
    placedAtLabel: istLabel(order.placedAt || order.createdAt),
    etaLabel: order.scheduledFor ? `Scheduled for ${istLabel(order.scheduledFor)}` : order.etaMinutes ? `${order.etaMinutes} minutes` : null,
    progress: progressOf(order),
    // Orders list and Order delivered.
    title: itemsTitle(order.items),
    dateLabel: relativeDay(order.placedAt || order.createdAt),
    arrivingByLabel: ACTIVE_STATUSES.includes(order.status) && order.estimatedDeliveryAt ? istTime(order.estimatedDeliveryAt) : null,
    deliveredAtLabel: istTime(order.deliveredAt),
    punctualityLabel: punctuality(order),
    canRate: order.status === "delivered" && !order.rating?.at,
    ratingTags: order.status === "delivered" && !order.rating?.at ? RATING_TAGS : [],
    paymentMethodLabel: PAYMENT_LABELS[order.paymentMethod] || order.paymentMethod,
    amountPaidPaise: paid ? order.bill?.grandTotalPaise ?? 0 : 0,
    // A cancelled cash order is never collected, so nothing is due on it.
    amountDueOnDeliveryPaise: order.paymentStatus === "cod_pending" && order.status !== "cancelled" ? order.bill?.grandTotalPaise ?? 0 : 0,
    // Order summary's total row: “Total paid” / “To pay on delivery” / “Refunded” / “Total to pay”
    // (“Order total” once a cancelled order has nothing to pay).
    totalLabel:
      order.status === "cancelled" && ["cod_pending", "pending"].includes(order.paymentStatus)
        ? "Order total"
        : { paid: "Total paid", cod_collected: "Total paid", partially_refunded: "Total paid", refunded: "Refunded", cod_pending: "To pay on delivery" }[order.paymentStatus] || "Total to pay",
    totalPaise: order.bill?.grandTotalPaise ?? 0,
    address: order.address || null,
    deliveryMode: order.deliveryMode,
    scheduledFor: order.scheduledFor || null,
    bill: order.bill,
    couponCode: order.couponCode || null,
    pointsUsed: order.pointsUsed || 0,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    statusHistory: (order.statusHistory || []).map((entry) => ({ status: entry.status, label: STATUS_LABELS[entry.status], at: entry.at, ...(view === "customer" ? {} : { by: entry.by, note: entry.note }) })),
    kitchenSteps: stepsView(order),
    currentActivity: (order.kitchenSteps || []).find((step) => step.state === "active")?.label || null,
    etaMinutes: order.etaMinutes,
    estimatedDeliveryAt: order.estimatedDeliveryAt,
    placedAt: order.placedAt || order.createdAt,
    acceptedAt: order.acceptedAt,
    readyAt: order.readyAt,
    dispatchedAt: order.dispatchedAt,
    deliveredAt: order.deliveredAt,
    cancelledAt: order.cancelledAt,
    cancellation: cancellationView(order),
    chefNote: order.chefNote || null,
    rating: order.rating?.at ? order.rating : null,
    rider: riderView(order),
    refundedPaise: order.refundedPaise || 0,
    invoiceId: order.invoice ? String(order.invoice._id || order.invoice) : null,
    invoiceNumber: order.invoice?.invoiceNumber || null,
    createdAt: order.createdAt,
  };
  if (view === "customer") return base;
  return {
    ...base,
    customer: { userId: String(order.user?._id || order.user), name: order.customer?.name || null, phone: view === "admin" ? order.customer?.phone : maskPhone(order.customer?.phone || "") },
    rider: order.rider?.name ? { ...order.rider } : null,
    actions: view === "kitchen" ? kitchenActions(order) : undefined,
    isFirstOrder: Boolean(order.isFirstOrder),
    slaAlertedAt: order.slaAlertedAt || null,
    deliveryJobId: order.deliveryJob ? String(order.deliveryJob._id || order.deliveryJob) : null,
    delivery: order.deliveryJob?.status ? { status: order.deliveryJob.status, provider: order.deliveryJob.provider, rider: order.deliveryJob.rider?.name ? order.deliveryJob.rider : null, trackingUrl: order.deliveryJob.trackingUrl || null, failureReason: order.deliveryJob.failureReason || null } : null,
    source: order.source,
  };
}

function realtimeSummary(order) {
  return {
    orderId: String(order._id),
    orderNumber: order.orderNumber,
    status: order.status,
    itemCount: (order.items || []).reduce((sum, item) => sum + item.qty, 0),
    totalPaise: order.bill?.grandTotalPaise,
    deliveryMode: order.deliveryMode,
    paymentMethod: order.paymentMethod,
    placedAt: order.placedAt,
    customerName: order.customer?.name || null,
  };
}

function broadcast(order, previous = null) {
  const at = new Date().toISOString();
  const orderId = String(order._id);
  if (!previous || previous !== order.status) {
    publish(`order:${orderId}`, "order:status", { orderId, status: order.status, at });
    publish(`order:${orderId}`, "track:status", order.status);
    publish(`user:${order.user}`, "order:status", { orderId, status: order.status, at });
  }
  const kitchenEvent = !previous && order.status === "placed" ? "kitchen:order_new" : "kitchen:order_updated";
  // Review-account demo orders never reach the kitchen desk.
  if (order.status !== "payment_pending" && order.status !== "payment_failed" && !order.isDemo) {
    publish(`kitchen:${order.kitchen}`, kitchenEvent, realtimeSummary(order));
  }
  publish("admin:ops", "kitchen:order_updated", { ...realtimeSummary(order), kitchenId: String(order.kitchen) });
}

// ------------------------------------------------------------------ placement

async function orderNumber(session) {
  const value = await nextSequence("order", { session });
  // Short, unguessable-enough, human-friendly: #MJ-10023 style, offset so numbers start at 5 digits.
  return `MJ-${10000 + value}`;
}

function stepsFrom(policy) {
  return (policy.kitchenSteps || []).map((label, index) => ({ key: `step_${index + 1}`, label, state: "pending", at: null }));
}

/**
 * Places an order from the cart. Re-prices on the server, checks the kitchen is
 * open and accepting, the address is in range and items are available; then in
 * one transaction creates the order, reserves daily stock, the coupon and the
 * points. Online payments return the gateway order to open checkout with; COD
 * orders are placed straight away. The cart is cleared once the order exists.
 */
export async function placeOrder(userId, input, options = {}) {
  // One placement at a time per customer: a double tap on Pay must never make
  // two orders (the cart is only emptied once the first order exists).
  const lockKey = `order:placing:${userId}`;
  // Fails closed: with Redis down the order is refused (503) rather than placed without the lock.
  const token = await acquireLock(lockKey, 60);
  if (!token) throw new AppError(409, "Your order is already being placed", [{ field: "order", message: "ORDER_IN_PROGRESS" }]);
  try {
    return await placeOrderLocked(userId, input, options);
  } finally {
    await releaseLock(lockKey, token);
  }
}

async function placeOrderLocked(userId, input, { platform = null, user: signedIn = null } = {}) {
  const rawCart = await Cart.findOne({ user: userId });
  const cart = await buildCart(userId, input, { user: signedIn, cart: rawCart });
  if (!cart.canCheckout) {
    const blocker = cart.blockers.find((item) => !item.soft) || cart.blockers[0];
    throw new AppError(409, blocker?.message || "Your cart cannot be ordered yet", cart.blockers.map((item) => ({ field: "cart", message: item.code })));
  }
  if (cart.coupon && !cart.coupon.valid) throw new AppError(409, cart.coupon.message, [{ field: "coupon", message: "COUPON_INVALID" }]);
  const paymentMethod = input.paymentMethod;
  const method = cart.paymentMethods.find((item) => item.method === paymentMethod);
  if (!method?.enabled) throw new AppError(422, "Choose an available payment method");

  const { kitchenRepository } = await import("../kitchen/kitchen.repository.js");
  const [user, kitchen] = await Promise.all([
    signedIn || User.findById(userId).lean(),
    kitchenRepository.findActiveById(cart.kitchen.kitchenId),
  ]);
  const policy = (await resolveSetting("order_policy", { kitchenId: kitchen._id, city: kitchen.city })).values;
  const address = cart.deliveryMode === "delivery" ? await Address.findById(cart.address.addressId).lean() : null;
  const orderable = cart.items.filter((line) => line.isAvailable);
  const stockLines = orderable.flatMap((line) => line.dishIds);
  const previousOrders = await Order.countDocuments({ user: userId, status: { $in: ["delivered", ...ACTIVE_STATUSES] } });
  const cod = paymentMethod === "cod";
  const now = new Date();
  const bill = cart.bill;

  const order = await withTransaction(async (session) => {
    const reserved = await reserveStock(stockLines, { session, at: now });
    if (!reserved) throw new AppError(409, "Some dishes just sold out. Check your cart.", [{ field: "cart", message: "ITEMS_UNAVAILABLE" }]);
    const [created] = await Order.create([{
      orderNumber: await orderNumber(session),
      stockReservedAt: now,
      user: userId,
      kitchen: kitchen._id,
      kitchenName: kitchen.name,
      city: kitchen.city,
      items: orderable.map((line) => ({
        lineId: line.lineId,
        kind: line.kind,
        dish: line.dishId || null,
        combo: line.comboId || null,
        name: line.name,
        imageUrl: line.imageUrl,
        isVeg: line.isVeg,
        qty: line.qty,
        portion: line.portion || null,
        mealUpgrade: line.mealUpgrade || null,
        options: line.options || [],
        specialInstructions: line.specialInstructions || null,
        unitPricePaise: line.unitPricePaise,
        totalPaise: line.totalPaise,
        dishIds: line.dishIds,
      })),
      customer: { name: user.name, phone: user.phoneNumber },
      address: address ? addressSnapshot(address) : null,
      deliveryMode: cart.deliveryMode,
      // Only a slot the cart validated (buildCart blocks times that are not offered).
      scheduledFor: cart.delivery?.type === "scheduled" ? new Date(cart.delivery.scheduledFor) : null,
      bill,
      couponCode: cart.coupon?.valid ? cart.coupon.code : null,
      pointsUsed: cart.points?.usedPoints || 0,
      paymentMethod,
      paymentStatus: cod ? "cod_pending" : "pending",
      status: cod ? "placed" : "payment_pending",
      statusHistory: [{ status: cod ? "placed" : "payment_pending", at: now, by: { userId: String(userId), role: "customer", name: user.name } }],
      kitchenSteps: stepsFrom(policy),
      etaMinutes: cart.etaMinutes,
      estimatedDeliveryAt: cart.delivery?.type === "scheduled" ? new Date(cart.delivery.scheduledFor) : new Date(now.getTime() + cart.etaMinutes * 60_000),
      placedAt: cod ? now : null,
      expiresAt: cod ? null : new Date(now.getTime() + policy.unpaidOrderExpiryMinutes * 60_000),
      chefNote: rawCart?.chefNote || null,
      isFirstOrder: previousOrders === 0,
      source: platform ? "admin" : "app",
      platform: input.platform || null,
      isDemo: isDemo(),
    }], session ? { session } : {});
    if (created.couponCode) {
      const coupon = await Coupon.findOne({ code: created.couponCode }).session(session || null).lean();
      if (coupon) await reserveRedemption({ coupon, userId, orderId: created._id, discountPaise: bill.discountPaise, session });
    }
    // Points are reserved on the order and will only be reduced from the user's
    // reward account once the order is completely delivered.
    if (cod) {
      await publishEvent("order.placed", { orderId: String(created._id), userId: String(userId), kitchenId: String(kitchen._id), totalPaise: bill.grandTotalPaise, paymentMethod, isFirstOrder: created.isFirstOrder }, { session, aggregate: { type: "order", id: created._id } });
    } else {
      await publishEvent("order.created", { orderId: String(created._id), userId: String(userId), kitchenId: String(kitchen._id), totalPaise: bill.grandTotalPaise }, { session, aggregate: { type: "order", id: created._id } });
    }
    return created;
  });

  await Cart.updateOne({ user: userId }, { $set: { items: [], couponCode: null, usePoints: false, tipPaise: 0, chefNote: null, scheduledFor: null }, $inc: { __v: 1 } });

  // C. If the gateway is down the order still exists: the app shows “Retry
  // payment” (POST /orders/{id}/retry-payment) instead of losing the cart.
  let payment = null;
  let paymentError = null;
  if (!cod) {
    try {
      payment = await startPayment(order, user, { saveMethod: input.savePaymentMethod === true });
    } catch (err) {
      logger.error({ err: err.message, orderId: String(order._id) }, "Could not start payment");
      paymentError = { message: "We could not open the payment page. Tap Retry payment.", retryable: true };
    }
  }
  if (cod) {
    broadcast(order);
    if (policy.acceptMode === "auto") await transition(order._id, "accepted", { actor: "system", note: "Accepted automatically" }).catch((err) => logger.warn({ err: err.message }, "Auto-accept failed"));
  }
  return { order: toOrder(await Order.findById(order._id).lean()), payment, paymentError };
}

/** Creates (or re-creates for a retry) the gateway order for an unpaid order. */
export async function startPayment(order, user, { saveMethod = false } = {}) {
  const gateway = await createGatewayOrder({ amountPaise: order.bill.grandTotalPaise, receipt: order.orderNumber, notes: { orderId: String(order._id), orderNumber: order.orderNumber } });
  // Saved cards / UPI live under a gateway customer (created once per Meal Ji customer).
  const { ensureGatewayCustomer } = await import("../payment/paymentMethod.service.js");
  const customerId = user ? await ensureGatewayCustomer(user) : null;
  const payment = await Payment.create({
    user: order.user,
    refType: "order",
    refId: order._id,
    kitchen: order.kitchen,
    amountPaise: order.bill.grandTotalPaise,
    method: order.paymentMethod,
    gateway: gateway.gateway,
    gatewayOrderId: gateway.gatewayOrderId,
    saveMethod: Boolean(saveMethod && customerId),
  });
  return {
    paymentId: String(payment._id),
    gateway: gateway.gateway,
    keyId: gateway.keyId,
    gatewayOrderId: gateway.gatewayOrderId,
    amountPaise: gateway.amountPaise,
    currency: "INR",
    prefill: { name: user?.name || null, contact: user?.phoneNumber || null, email: user?.email || null },
    description: `Meal Ji order ${order.orderNumber}`,
   customerId,
    checkoutOptions: customerId ? { customer_id: customerId, ...(saveMethod ? { save: 1 } : {}) } : {},
    canSaveMethod: Boolean(customerId),
    checkoutUrl: `${env.publicBaseUrl}/api/v1/payments/checkout/${order._id}`,
  };
}

export async function retryPayment(userId, orderId) {
  // One retry at a time per order: two taps must not start two payments.
  const lockKey = `order:retry:${orderId}`;
  const token = await acquireLock(lockKey, 30);
  if (!token) throw new AppError(409, "This payment is already being retried");
  try {
    return await retryPaymentLocked(userId, orderId);
  } finally {
    await releaseLock(lockKey, token);
  }
}

async function retryPaymentLocked(userId, orderId) {
  const order = await Order.findOne({ _id: objectId(orderId, "order ID"), user: userId });
  if (!order) throw new AppError(404, "Order not found");
  if (!["payment_pending", "payment_failed"].includes(order.status)) throw new AppError(409, "This order does not need payment");
  const policy = (await resolveSetting("order_policy", { kitchenId: order.kitchen })).values;
  const expiresAt = new Date(Date.now() + policy.unpaidOrderExpiryMinutes * 60_000);
  if (order.status === "payment_failed") {
    // Claim the order first (two taps on Retry must not take the stock twice),
    // then take back the stock that was released when the payment failed.
    const now = new Date();
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, status: "payment_failed" },
      { $set: { status: "payment_pending", expiresAt, stockReservedAt: now }, $push: { statusHistory: { status: "payment_pending", at: now, by: { userId: String(userId), role: "customer" }, note: "Payment retried" } } },
      { new: true },
    );
    if (!claimed) throw new AppError(409, "This payment is already being retried");
    const ok = await reserveStock(order.items.flatMap((item) => item.dishIds), { at: now });
    if (!ok) {
      await Order.updateOne({ _id: order._id, status: "payment_pending" }, { $set: { status: "payment_failed", stockReservedAt: null }, $push: { statusHistory: { status: "payment_failed", at: new Date(), by: { role: "system" }, note: "Sold out on retry" } } });
      throw new AppError(409, "Some dishes just sold out. Check your cart.", [{ field: "cart", message: "ITEMS_UNAVAILABLE" }]);
    }
    return { order: toOrder(claimed.toObject()), payment: await startPayment(claimed, await User.findById(userId).lean()) };
  }
  order.expiresAt = expiresAt;
  await order.save();
  return { order: toOrder(order.toObject()), payment: await startPayment(order, await User.findById(userId).lean()) };
}

// ------------------------------------------------------------------ transitions

const TIMESTAMP = { placed: "placedAt", accepted: "acceptedAt", ready: "readyAt", dispatched: "dispatchedAt", delivered: "deliveredAt", cancelled: "cancelledAt" };

/**
 * Moves an order to `to` if the actor may. Handles timestamps, history, kitchen
 * steps, stock/coupon/points release on cancellation, the domain event and the
 * realtime fan-out. Idempotent when the order is already in `to`.
 */
export async function transition(orderId, to, options = {}) {
  const work = (session) => applyTransition(orderId, to, { ...options, session });
  const result = options.session ? await work(options.session) : await withTransaction(work);
  if (result.changed) await afterTransition(result.order, result.previous, to);
  return result.order;
}

/**
 * The status change itself. The save only matches while the order is still in
 * the status that was read, so two parallel changes (kitchen accepts while the
 * watchdog cancels, cancel vs deliver) can never both win. The order's events
 * are written in the same transaction as the change.
 */
async function applyTransition(orderId, to, { actor, by = null, note = null, reason = null, cancelledBy = null, session = null }) {
  const order = await Order.findById(orderId).session(session || null);
  if (!order) throw new AppError(404, "Order not found");
  if (order.status === to) return { order, changed: false };
  if (!allowedFor(order, to, actor)) throw new AppError(409, `Cannot move an order from "${STATUS_LABELS[order.status]}" to "${STATUS_LABELS[to]}"`);
  const previous = order.status;
  const now = new Date();
  order.status = to;
  if (TIMESTAMP[to]) order[TIMESTAMP[to]] = now;
  order.statusHistory.push({ status: to, at: now, by: by || { role: actor }, note: note || reason || null });

  if (to === "preparing" && order.kitchenSteps.length && !order.kitchenSteps.some((step) => step.state !== "pending")) {
    order.kitchenSteps[0].state = "active";
    order.kitchenSteps[0].at = now;
  }
  if (["ready", "dispatched", "delivered"].includes(to)) {
    for (const step of order.kitchenSteps) {
      if (step.state !== "done") {
        step.state = "done";
        step.at = step.at || now;
      }
    }
  }
  if (to === "accepted" && order.etaMinutes) order.estimatedDeliveryAt = new Date(now.getTime() + order.etaMinutes * 60_000);
  if (to === "delivered" && order.paymentStatus === "cod_pending") order.paymentStatus = "cod_collected";
  if (to === "cancelled") order.cancellation = { by: cancelledBy || actor, reason: reason || null, note };
  if (to === "payment_failed") order.paymentStatus = "failed";
  if (to === "placed") {
    order.placedAt = now;
    order.expiresAt = null;
  }
  order.$where = { status: previous };
  try {
    await order.save({ session: session || undefined });
  } catch (err) {
    if (err?.name !== "DocumentNotFoundError") throw err;
    // Someone else changed the order between the read and this save.
    const fresh = await Order.findById(orderId).session(session || null);
    if (fresh?.status === to) return { order: fresh, changed: false };
    throw new AppError(409, "This order was just updated. Refresh and try again.", [{ field: "status", message: "ORDER_CHANGED" }]);
  }

  const payload = { orderId: String(order._id), userId: String(order.user), kitchenId: String(order.kitchen), from: previous, to, actor, reason: reason || null, totalPaise: order.bill?.grandTotalPaise, paymentMethod: order.paymentMethod, isFirstOrder: order.isFirstOrder };
  const options = { aggregate: { type: "order", id: order._id }, session };
  // In a transaction the events commit (or roll back) with the status change.
  const record = (name) => (session ? publishEvent(name, payload, options) : publishEventSafe(name, payload, options));
  await record("order.status_changed");
  if (to === "placed") await record("order.placed");
  if (to === "delivered") await record("order.delivered");
  if (to === "cancelled") await record("order.cancelled");
  return { order, previous, changed: true };
}

/** Runs once the change is saved: give back stock, offer and points; tell the screens. */
export async function afterTransition(order, previous, to) {
  // A failed payment keeps the offer and points for a retry; cancelling gives them back.
  if ((to === "cancelled" || to === "payment_failed") && previous !== "payment_failed") {
    // Released for the day it was taken (a cancel after midnight must not free today's stock).
    await releaseStock(order.items.flatMap((item) => item.dishIds), { at: order.stockReservedAt || order.placedAt || order.createdAt }).catch(() => {});
  }
  if (to === "cancelled") {
    await releaseRedemption(order._id).catch(() => {});
    if (order.pointsDeductedAt && order.pointsUsed > 0) {
      await refundSpentPoints({ userId: order.user, referenceId: String(order._id), title: `Points back from order ${order.orderNumber}` }).catch(() => {});
    }
  }
  if (to === "delivered") {
    // Until order is completely delivered, points are not reduced from user reward account.
    // Deduct points used on this order now that delivery is complete.
    if (order.pointsUsed > 0 && !order.pointsDeductedAt) {
      try {
        await spendPoints({
          userId: order.user,
          points: order.pointsUsed,
          source: "checkout",
          title: `Used on order ${order.orderNumber}`,
          referenceType: "order",
          referenceId: String(order._id),
          dedupeKey: `order:${order._id}:spend`,
        });
        await Order.updateOne({ _id: order._id }, { $set: { pointsDeductedAt: new Date() } });
      } catch (err) {
        logger.warn({ err: err.message, orderId: order._id }, "Could not spend points on delivery");
      }
    }
    // Also if this order used a reward redemption coupon, finalize points deduction if needed
    if (order.couponCode) {
      try {
        const { RewardRedemption } = await import("../rewards/rewards.model.js");
        const redemption = await RewardRedemption.findOne({
          couponCode: order.couponCode,
          user: order.user,
          status: { $in: ["issued", "reserved"] },
        });
        if (redemption) {
          redemption.status = "used";
          await redemption.save();
        }
      } catch (rErr) {
        logger.warn({ err: rErr.message, orderId: order._id }, "Could not update reward redemption status on delivery");
      }
    }
  }
  broadcast(order, previous === "payment_pending" && to === "placed" ? null : previous);
}

export async function setKitchenStep(kitchenId, orderId, { stepKey, state }) {
  let order = await Order.findOne({ _id: objectId(orderId, "order ID"), kitchen: kitchenId });
  if (!order) throw new AppError(404, "Order not found");
  if (!["accepted", "preparing"].includes(order.status)) throw new AppError(409, "Steps can be updated while the order is being prepared");
  const index = order.kitchenSteps.findIndex((step) => step.key === stepKey);
  if (index < 0) throw new AppError(404, "Step not found");
  // The first step starts the cooking: a real status change (event, "Cooking now" notification, order:status).
  // Re-read afterwards: the transition saved its own copy (with a status guard) in a transaction.
  if (order.status === "accepted") {
    await transition(order._id, "preparing", { actor: "kitchen", note: "Kitchen started the first step" });
    order = await Order.findOne({ _id: order._id, kitchen: kitchenId });
    if (order?.status !== "preparing") throw new AppError(409, "This order was just updated. Refresh and try again.");
  }
  const now = new Date();
  order.kitchenSteps.forEach((step, position) => {
    if (position < index && step.state !== "done") {
      step.state = "done";
      step.at = step.at || now;
    }
  });
  order.kitchenSteps[index].state = state;
  order.kitchenSteps[index].at = now;
  if (state === "done" && order.kitchenSteps[index + 1] && order.kitchenSteps[index + 1].state === "pending") {
    order.kitchenSteps[index + 1].state = "active";
    order.kitchenSteps[index + 1].at = now;
  }
  await order.save();
  const step = order.kitchenSteps[index];
  const active = order.kitchenSteps.find((item) => item.state === "active");
  publish(`order:${order._id}`, "order:kitchen_step", { orderId: String(order._id), stepKey: step.key, label: step.label, state: step.state, at: now.toISOString(), currentActivity: active?.label || null });
  publish(`kitchen:${order.kitchen}`, "kitchen:order_updated", realtimeSummary(order));
  return toOrder(order.toObject(), { view: "kitchen" });
}

// ------------------------------------------------------------------ customer

export async function listMyOrders(userId, { page = 1, limit = 20, status }) {
  const filter = { user: userId };
  if (status === "active") filter.status = { $in: [...ACTIVE_STATUSES, "payment_pending"] };
  if (status === "past") filter.status = { $in: ["delivered", "cancelled", "payment_failed"] };
  const [items, total, active, past] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate("invoice", "invoiceNumber").lean(),
    Order.countDocuments(filter),
    // Tab badges: Current (n) and Past (n).
    Order.countDocuments({ user: userId, status: { $in: [...ACTIVE_STATUSES, "payment_pending"] } }),
    Order.countDocuments({ user: userId, status: { $in: ["delivered", "cancelled", "payment_failed"] } }),
  ]);
  // “Ordered 3x”: how many delivered orders had exactly the same dishes/combos (last 300 orders).
  const delivered = await Order.find({ user: userId, status: "delivered" }).sort({ createdAt: -1 }).limit(300).select("items.kind items.dish items.combo").lean();
  const times = new Map();
  for (const order of delivered) times.set(itemsSignature(order), (times.get(itemsSignature(order)) || 0) + 1);
  return {
    items: items.map((order) => {
      const timesOrdered = times.get(itemsSignature(order)) || 0;
      return { ...toOrder(order), timesOrdered, timesOrderedLabel: timesOrdered >= 2 ? `Ordered ${timesOrdered}x` : null };
    }),
    page, limit, total, hasMore: page * limit < total, counts: { active, past },
  };
}

/** The same order again = the same dishes and combos (quantities and options aside). */
function itemsSignature(order) {
  return [...new Set((order.items || []).map((item) => `${item.kind || "dish"}:${String(item.dish || item.combo)}`))].sort().join("|");
}

export async function getMyOrder(userId, orderId) {
  // With the invoice number, so Order details can show it to the customer.
  const order = await Order.findOne({ _id: objectId(orderId, "order ID"), user: userId }).populate("invoice", "invoiceNumber").lean();
  if (!order) throw new AppError(404, "Order not found");
  return order;
}

export async function liveView(userId, orderId) {
  const order = await getMyOrder(userId, orderId);
  const minutesLeft = order.estimatedDeliveryAt && ACTIVE_STATUSES.includes(order.status) ? Math.max(0, Math.round((new Date(order.estimatedDeliveryAt) - Date.now()) / 60_000)) : null;
  return {
    orderId: String(order._id),
    orderNumber: order.orderNumber,
    status: order.status,
    statusLabel: STATUS_LABELS[order.status],
    timeline: ["placed", "accepted", "preparing", "ready", order.deliveryMode === "pickup" ? null : "dispatched", "delivered"].filter(Boolean).map((status) => ({
      status,
      label: STATUS_LABELS[status],
      done: (order.statusHistory || []).some((entry) => entry.status === status),
      at: (order.statusHistory || []).find((entry) => entry.status === status)?.at || null,
      time: istTime((order.statusHistory || []).find((entry) => entry.status === status)?.at),
    })),
    kitchenSteps: stepsView(order),
    liveSteps: liveSteps(order),
    currentActivity: (order.kitchenSteps || []).find((step) => step.state === "active")?.label || null,
    // “Right now: Charring in the tandoor.” (or what is happening before/after the kitchen steps).
    activityText: (() => {
      const active = (order.kitchenSteps || []).find((step) => step.state === "active");
      return active && order.status === "preparing" ? `${active.label}.` : ACTIVITY_TEXT[order.status] || (order.status === "preparing" ? "Your food is being prepared." : null);
    })(),
    etaMinutes: minutesLeft,
    estimatedDeliveryAt: order.estimatedDeliveryAt,
    // “Arriving by” · “9:25 PM” · “• 14 min” as separate pieces.
    arrivingAtLabel: order.estimatedDeliveryAt && ACTIVE_STATUSES.includes(order.status) ? istTime(order.estimatedDeliveryAt) : null,
    // “Arriving by 9:25 PM • 14 min”
    arrivingByLabel: order.estimatedDeliveryAt && ACTIVE_STATUSES.includes(order.status) ? `Arriving by ${istTime(order.estimatedDeliveryAt)}${minutesLeft != null ? ` • ${minutesLeft} min` : ""}` : null,
    rider: riderView(order),
    canCancel: customerCanCancel(order, (await resolveSetting("order_policy", { kitchenId: order.kitchen })).values),
    cancelReasons: CANCEL_REASONS,
    cancellation: cancellationView(order),
    canRate: order.status === "delivered" && !order.rating?.at,
    rating: order.rating?.at ? order.rating : null,
  };
}

export async function trackingView(userId, orderId) {
  const order = await getMyOrder(userId, orderId);
  const { DeliveryJob } = await import("../delivery/delivery.model.js");
  const job = order.deliveryJob ? await DeliveryJob.findById(order.deliveryJob).lean() : null;
  const { kitchenRepository } = await import("../kitchen/kitchen.repository.js");
  const kitchen = await kitchenRepository.findActiveById(order.kitchen);
  const active = ACTIVE_STATUSES.includes(order.status);
  const fieldsFor = (fallbackEta) => trackingFields(job, { fallbackEta, active, canCallRider: riderCallable(job) });
  let fields = fieldsFor(order.estimatedDeliveryAt);
  const route = active ? await trackingRoute(order, kitchen, fields.location) : null;
  // Riders without a partner ETA (kitchen riders): the road travel time from where they are.
  if (route?.from === "rider" && route.durationSec != null && !job?.eta) fields = fieldsFor(new Date(Date.now() + route.durationSec * 1000));
  return {
    orderId: String(order._id),
    status: order.status,
    kitchen: kitchen ? { name: kitchen.name, latitude: kitchen.latitude, longitude: kitchen.longitude } : null,
    destination: order.address ? { latitude: order.address.latitude, longitude: order.address.longitude, fullAddress: order.address.fullAddress, name: displayLabel(order.address) } : null,
    rider: riderView(order),
    ...fields,
    route,
  };
}

/**
 * Road route for the tracking map: from the rider once the food is picked up, else from the
 * kitchen, to the door. Cached per order and asked again only when the start point moved
 * about 100 m or (with a rider) after a minute, so a screen refreshing every 30 s makes at
 * most one Google call a minute. Null when there is no route (the map draws a straight line).
 */
async function trackingRoute(order, kitchen, riderLocation) {
  const point = (latitude, longitude) => (Number.isFinite(latitude) && Number.isFinite(longitude) ? { latitude, longitude } : null);
  const to = point(order.address?.latitude, order.address?.longitude);
  const fromRider = riderLocation?.lat != null;
  const from = fromRider ? point(riderLocation.lat, riderLocation.lng) : point(kitchen?.latitude, kitchen?.longitude);
  if (!from || !to) return null;
  const key = `tracking:route:${order._id}`;
  const cached = await storeGetOptional(key);
  const hit = cached.ok && cached.value ? JSON.parse(cached.value) : null;
  const fresh = hit && hit.fromRider === fromRider
    && distanceKm(hit.start.latitude, hit.start.longitude, from.latitude, from.longitude) < 0.1
    && (!fromRider || Date.now() - hit.at < 60_000);
  if (fresh) return hit.route;
  const found = await roadRoute({ from, to });
  if (!found) return hit?.route ?? null;
  const route = { ...found, from: fromRider ? "rider" : "kitchen" };
  await storeSet(key, JSON.stringify({ start: from, fromRider, at: Date.now(), route }), 3600).catch(() => {});
  return route;
}

export async function cancelMyOrder(userId, orderId, { reason }) {
  const order = await getMyOrder(userId, orderId);
  const policy = (await resolveSetting("order_policy", { kitchenId: order.kitchen })).values;
  if (!customerCanCancel(order, policy)) throw new AppError(409, "This order can no longer be cancelled here. Contact support.");
  const updated = await transition(order._id, "cancelled", { actor: order.status === "placed" ? "customer" : "customer", by: { userId: String(userId), role: "customer" }, reason: reason || "Cancelled by customer", cancelledBy: "customer" });
  await refundIfPaid(updated, { reason: "Order cancelled by customer", actor: { userId: String(userId), role: "customer" }, automatic: true });
  return toOrder(await Order.findById(order._id).lean());
}

export async function rateOrder(userId, orderId, input) {
  const order = await Order.findOne({ _id: objectId(orderId, "order ID"), user: userId });
  if (!order) throw new AppError(404, "Order not found");
  if (order.status !== "delivered") throw new AppError(409, "You can rate an order once it is delivered");
  if (order.rating?.at) throw new AppError(409, "You already rated this order");
  const policy = (await resolveSetting("order_policy", { kitchenId: order.kitchen })).values;
  if (Date.now() - new Date(order.deliveredAt).getTime() > policy.ratingWindowDays * 24 * 3600_000) throw new AppError(409, "The rating window for this order has closed");
  const rating = {
    food: input.foodRating,
    delivery: input.deliveryRating ?? null,
    tags: (input.tags || []).filter((tag) => typeof tag === "string").map((tag) => tag.trim().slice(0, 40)).filter(Boolean).slice(0, 10),
    comment: input.comment ? String(input.comment).slice(0, 500) : null,
    dishRatings: (input.dishRatings || []).slice(0, 20)
      .filter((item) => Number.isInteger(Number(item?.rating)) && item.rating >= 1 && item.rating <= 5 && order.items.some((line) => String(line.dish) === String(item.dishId)))
      .map((item) => ({ dishId: item.dishId, rating: Number(item.rating) })),
    at: new Date(),
  };
  // Two taps on Submit: only the first one claims the rating.
  const claimed = await Order.updateOne({ _id: order._id, "rating.at": null }, { $set: { rating } });
  if (!claimed.modifiedCount) throw new AppError(409, "You already rated this order");
  // Rolling averages, updated in one atomic step per document (no lost updates).
  const addScore = (score) => [{ $set: {
    ratingAvg: { $divide: [{ $add: [{ $multiply: [{ $ifNull: ["$ratingAvg", 0] }, { $ifNull: ["$ratingCount", 0] }] }, score] }, { $add: [{ $ifNull: ["$ratingCount", 0] }, 1] }] },
    ratingCount: { $add: [{ $ifNull: ["$ratingCount", 0] }, 1] },
  } }];
  const dishScores = rating.dishRatings.length ? rating.dishRatings : order.items.filter((item) => item.dish).map((item) => ({ dishId: item.dish, rating: input.foodRating }));
  for (const score of dishScores) await KitchenDish.updateOne({ _id: score.dishId }, addScore(Number(score.rating)));
  await Kitchen.updateOne({ _id: order.kitchen }, addScore(input.foodRating));
  order.rating = rating;
  await publishEventSafe("order.rated", { orderId: String(order._id), userId: String(userId), kitchenId: String(order.kitchen), foodRating: input.foodRating, deliveryRating: input.deliveryRating ?? null }, { aggregate: { type: "order", id: order._id } });
  return toOrder(order.toObject());
}

/** Puts a past order's items back into the cart (only what is still orderable). */
export async function reorder(userId, orderId, { replaceCart = false } = {}) {
  const order = await getMyOrder(userId, orderId);
  const { addItem, buildCart: build } = await import("../cart/cart.service.js");
  // The cart holds another kitchen's food: ask first (same answer as Add to cart).
  const current = await Cart.findOne({ user: userId }).select("kitchen items").lean();
  if (current?.items?.length && current.kitchen && String(current.kitchen) !== String(order.kitchen) && !replaceCart) {
    throw new AppError(409, "Your cart has items from another kitchen. Replace them?", [{ field: "cart", message: "CART_KITCHEN_MISMATCH" }]);
  }
  const skipped = [];
  let first = replaceCart;
  for (const item of order.items) {
    try {
      await addItem(userId, {
        dishId: item.kind === "dish" ? String(item.dish) : undefined,
        comboId: item.kind === "combo" ? String(item.combo) : undefined,
        qty: item.qty,
        portionId: item.portion?.portionId || null,
        mealUpgrade: Boolean(item.mealUpgrade),
        optionIds: (item.options || []).map((option) => option.optionId),
        specialInstructions: item.specialInstructions || null,
        replaceCart: first,
      });
      first = false;
    } catch (err) {
      skipped.push({ name: item.name, reason: err.message });
    }
  }
  const cart = await build(userId);
  return { cart, skipped, added: order.items.length - skipped.length, message: skipped.length ? `${skipped.length} item${skipped.length === 1 ? " is" : "s are"} not available right now` : null };
}

export async function usualDishes(userId, kitchenId, limit = 6) {
  const rows = await Order.aggregate([
    { $match: { user: new mongoose.Types.ObjectId(String(userId)), kitchen: new mongoose.Types.ObjectId(String(kitchenId)), status: "delivered" } },
    { $sort: { createdAt: -1 } },
    { $limit: 30 },
    { $unwind: "$items" },
    { $match: { "items.dish": { $ne: null } } },
    { $group: { _id: "$items.dish", count: { $sum: "$items.qty" }, last: { $max: "$createdAt" } } },
    { $sort: { count: -1, last: -1 } },
    { $limit: limit * 2 },
  ]);
  // The live dishes are already in the cached menu (no extra database read).
  const byId = new Map((await kitchenMenu(String(kitchenId))).rawDishes.map((dish) => [String(dish._id), dish]));
  return rows.map((row) => byId.get(String(row._id))).filter(Boolean).slice(0, limit).map((dish) => toDish(dish));
}

// ------------------------------------------------------------------ refunds on cancel

/** Starts a full refund for a paid online order (used on cancellations). */
export async function refundIfPaid(order, { reason, actor, automatic = false }) {
  if (!["paid", "partially_refunded"].includes(order.paymentStatus)) return null;
  const { refundableForOrder, requestRefund } = await import("../payment/payment.service.js");
  // Paid minus refunds already asked for (also the ones still in progress).
  const amountPaise = await refundableForOrder(order);
  if (amountPaise <= 0) return null;
  return requestRefund({ orderId: order._id, amountPaise, reason, actor, permissions: automatic ? ["refunds.approve"] : actor?.permissions || [] });
}

// ------------------------------------------------------------------ kitchen desk

export async function listKitchenOrders(kitchenId, { scope = "active", date = null, page = 1, limit = 50 }) {
  const filter = { kitchen: kitchenId, isDemo: { $ne: true } };
  if (scope === "active") filter.status = { $in: ACTIVE_STATUSES };
  else if (scope === "new") filter.status = "placed";
  else {
    filter.status = { $in: ["delivered", "cancelled"] };
    const day = date || istDateKey();
    filter.createdAt = { $gte: istDateTime(day, "00:00"), $lt: istDateTime(addIstDays(day, 1), "00:00") };
  }
  const [items, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: scope === "history" ? -1 : 1 }).skip((page - 1) * limit).limit(limit).populate("deliveryJob", "status provider rider trackingUrl failureReason").lean(),
    Order.countDocuments(filter),
  ]);
  return { items: items.map((order) => toOrder(order, { view: "kitchen" })), page, limit, total };
}

export async function kitchenSummary(kitchenId) {
  const start = istDateTime(istDateKey(), "00:00");
  const [row] = await Order.aggregate([
    { $match: { kitchen: new mongoose.Types.ObjectId(String(kitchenId)), createdAt: { $gte: start }, status: { $nin: ["payment_pending", "payment_failed"] }, isDemo: { $ne: true } } },
    {
      $group: {
        _id: null,
        orders: { $sum: 1 },
        delivered: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] } },
        cancelled: { $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] } },
        active: { $sum: { $cond: [{ $in: ["$status", ACTIVE_STATUSES] }, 1, 0] } },
        newOrders: { $sum: { $cond: [{ $eq: ["$status", "placed"] }, 1, 0] } },
        salesPaise: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, "$bill.itemTotalPaise", 0] } },
        acceptMs: { $avg: { $cond: [{ $and: ["$acceptedAt", "$placedAt"] }, { $subtract: ["$acceptedAt", "$placedAt"] }, null] } },
        prepMs: { $avg: { $cond: [{ $and: ["$readyAt", "$acceptedAt"] }, { $subtract: ["$readyAt", "$acceptedAt"] }, null] } },
      },
    },
  ]);
  return {
    date: istDateKey(),
    orders: row?.orders || 0,
    delivered: row?.delivered || 0,
    cancelled: row?.cancelled || 0,
    active: row?.active || 0,
    newOrders: row?.newOrders || 0,
    salesPaise: row?.salesPaise || 0,
    avgAcceptMinutes: row?.acceptMs ? Math.round(row.acceptMs / 60_000) : null,
    avgPrepMinutes: row?.prepMs ? Math.round(row.prepMs / 60_000) : null,
  };
}

export async function kitchenSetStatus(kitchenId, orderId, { status, reason }, by) {
  const order = await Order.findOne({ _id: objectId(orderId, "order ID"), kitchen: kitchenId }).lean();
  if (!order) throw new AppError(404, "Order not found");
  if (status === "cancelled" && !reason) throw new AppError(422, "Give a reason for rejecting the order");
  // The partner's rider moves a partner-run delivery (picked up → dispatched, delivered); the kitchen can't do it by hand.
  if (["dispatched", "delivered"].includes(status) && (await partnerRunsDelivery(order.deliveryJob))) {
    throw new AppError(409, "This delivery is run by the delivery partner: it updates when the rider picks up and delivers");
  }
  const updated = await transition(order._id, status, { actor: "kitchen", by, reason, cancelledBy: "kitchen" });
  if (status === "cancelled") await refundIfPaid(updated, { reason: `Rejected by kitchen: ${reason}`, actor: by, automatic: true });
  return toOrder((await Order.findById(order._id).lean()), { view: "kitchen" });
}

// ------------------------------------------------------------------ admin

export async function listOrders(query) {
  const page = query.page || 1;
  const limit = query.limit || 25;
  const filter = {};
  if (query.status) filter.status = query.status === "active" ? { $in: ACTIVE_STATUSES } : query.status;
  if (query.kitchenId) filter.kitchen = objectId(query.kitchenId, "kitchen ID");
  if (query.userId) filter.user = objectId(query.userId, "user ID");
  if (query.paymentStatus) filter.paymentStatus = query.paymentStatus;
  if (query.paymentMethod) filter.paymentMethod = query.paymentMethod;
  if (query.q) {
    const text = String(query.q).trim();
    filter.$or = [{ orderNumber: { $regex: escapeRegex(text.toUpperCase()) } }, { "customer.phone": { $regex: escapeRegex(text.replace(/\D/g, "") || "^$") } }, { "customer.name": { $regex: escapeRegex(text), $options: "i" } }];
  }
  if (query.from || query.to) {
    filter.createdAt = {};
    if (query.from) filter.createdAt.$gte = new Date(query.from);
    if (query.to) filter.createdAt.$lte = new Date(query.to);
  }
  const [items, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);
  return { items: items.map((order) => toOrder(order, { view: "admin" })), page, limit, total };
}

export async function getOrderAdmin(orderId) {
  const order = await Order.findById(objectId(orderId, "order ID")).populate("invoice", "invoiceNumber").lean();
  if (!order) throw new AppError(404, "Order not found");
  const [payments, refunds] = await Promise.all([
    Payment.find({ refType: "order", refId: order._id }).sort({ createdAt: -1 }).lean(),
    (await import("../payment/payment.model.js")).Refund.find({ order: order._id }).sort({ createdAt: -1 }).lean(),
  ]);
  const { DeliveryJob } = await import("../delivery/delivery.model.js");
  const delivery = order.deliveryJob ? await DeliveryJob.findById(order.deliveryJob).lean() : null;
  return {
    ...toOrder(order, { view: "admin" }),
    payments: payments.map((payment) => ({ paymentId: String(payment._id), gateway: payment.gateway, method: payment.method, amountPaise: payment.amountPaise, status: payment.status, gatewayPaymentId: payment.gatewayPaymentId, failureReason: payment.failureReason, capturedAt: payment.capturedAt, createdAt: payment.createdAt })),
    refunds: refunds.map((refund) => ({ refundId: String(refund._id), amountPaise: refund.amountPaise, reason: refund.reason, status: refund.status, requestedBy: refund.requestedBy, reviewedBy: refund.reviewedBy, processedAt: refund.processedAt, createdAt: refund.createdAt })),
    delivery: delivery ? { jobId: String(delivery._id), provider: delivery.provider, status: delivery.status, rider: delivery.rider, costPaise: delivery.costPaise, history: delivery.history } : null,
  };
}

export async function adminSetStatus(orderId, { status, reason }, by) {
  const order = await transition(objectId(orderId, "order ID"), status, { actor: "admin", by, reason, cancelledBy: "admin" });
  return toOrder(order.toObject(), { view: "admin" });
}

/**
 * Admin cancel with an optional refund: "full" refunds what was paid, "partial"
 * refunds `amountPaise`, "none" refunds nothing (e.g. COD not yet collected).
 */
export async function adminCancel(orderId, { reason, refund = "full", amountPaise = null }, actor) {
  const { refundableForOrder, requestRefund } = await import("../payment/payment.service.js");
  // Work out (and check) the refund before cancelling, so a bad amount never leaves a cancelled, unrefunded order.
  const before = await Order.findById(objectId(orderId, "order ID")).lean();
  if (!before) throw new AppError(404, "Order not found");
  const refundable = ["paid", "partially_refunded", "cod_collected"].includes(before.paymentStatus) && refund !== "none" ? await refundableForOrder(before) : 0;
  if (refund === "partial" && (!Number.isInteger(amountPaise) || amountPaise <= 0 || amountPaise > refundable)) throw new AppError(422, `At most ₹${(refundable / 100).toFixed(2)} can be refunded`);
  const order = await transition(before._id, "cancelled", { actor: "admin", by: actor, reason, cancelledBy: "admin" });
  let refundResult = null;
  // Online payments (also partly refunded ones) and cash already collected can be refunded.
  const amount = refund === "partial" ? amountPaise : refundable;
  if (amount > 0) {
    refundResult = await requestRefund({ orderId: order._id, amountPaise: amount, reason: `Cancelled: ${reason}`, actor, permissions: actor.permissions });
  }
  return { order: toOrder((await Order.findById(order._id).lean()), { view: "admin" }), refund: refundResult };
}

// ------------------------------------------------------------------ jobs

/**
 * Every minute: expires unpaid online orders, raises accept-SLA alerts and
 * auto-cancels (with refund) orders the kitchen never accepted.
 */
export async function orderWatchdog() {
  const now = new Date();
  let changed = 0;
  const unpaid = await Order.find({ status: "payment_pending", expiresAt: { $lte: now } }).limit(200).lean();
  for (const order of unpaid) {
    await transition(order._id, "payment_failed", { actor: "system", note: "Payment not completed in time" }).catch(() => {});
    changed += 1;
  }
  // Failed payments not retried within a day are closed, releasing offers and points.
  const stale = await Order.find({ status: "payment_failed", updatedAt: { $lte: new Date(now.getTime() - 24 * 3600_000) } }).limit(200).lean();
  for (const order of stale) {
    await transition(order._id, "cancelled", { actor: "system", reason: "Payment was not completed", cancelledBy: "system" }).catch(() => {});
    changed += 1;
  }
  // Demo orders are moved along by the demo order runner, not the kitchen.
  const waiting = await Order.find({ status: "placed", placedAt: { $ne: null }, isDemo: { $ne: true } }).limit(500).lean();
  for (const order of waiting) {
    const policy = (await resolveSetting("order_policy", { kitchenId: order.kitchen })).values;
    const waitedMin = (now - new Date(order.placedAt)) / 60_000;
    if (policy.autoCancelAfterMinutes > 0 && waitedMin >= policy.autoCancelAfterMinutes) {
      const cancelled = await transition(order._id, "cancelled", { actor: "system", reason: "The kitchen did not accept in time", cancelledBy: "system" }).catch(() => null);
      if (cancelled) await refundIfPaid(cancelled, { reason: "Auto-cancelled: not accepted in time", actor: { role: "system" }, automatic: true }).catch(() => {});
      changed += 1;
      continue;
    }
    if (!order.slaAlertedAt && waitedMin >= policy.acceptSlaMinutes) {
      await Order.updateOne({ _id: order._id }, { $set: { slaAlertedAt: now } });
      publish(`kitchen:${order.kitchen}`, "kitchen:sla_breach", { orderId: String(order._id), orderNumber: order.orderNumber, waitingMinutes: Math.round(waitedMin) });
      publish("admin:ops", "kitchen:sla_breach", { orderId: String(order._id), orderNumber: order.orderNumber, kitchenId: String(order.kitchen), waitingMinutes: Math.round(waitedMin) });
      await publishEventSafe("order.sla_breached", { orderId: String(order._id), kitchenId: String(order.kitchen), waitingMinutes: Math.round(waitedMin) });
      changed += 1;
    }
  }
  return changed;
}
