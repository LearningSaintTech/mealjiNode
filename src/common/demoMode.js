import { AsyncLocalStorage } from "node:async_hooks";
import { env } from "../config/env.js";
import { normalizeMobile } from "./phone.util.js";

/**
 * Demo mode for the one App Store / Play Store review account (APPLE_REVIEW_PHONE,
 * only while APPLE_REVIEW_OTP_ENABLED). Reviewers sign in from anywhere in the
 * world at any hour, so for that account only:
 *  - the kitchen is found from its demo address, never from the phone's GPS;
 *  - the kitchen counts as open (reviewers are rarely in Indian kitchen hours);
 *  - payments use the sandbox gateway (no real money moves);
 *  - orders and plan meals never reach the kitchen desk or a rider, and the
 *    demo order runner moves them through tracking on its own.
 * Every other account is untouched: normal location, hours, payments and delivery.
 */
const store = new AsyncLocalStorage();

/** True for the review account (a customer, never staff). */
export function isReviewUser(user) {
  if (!env.appleReviewOtpEnabled || !env.appleReviewPhone || !user?.phoneNumber) return false;
  const role = user.role?.slug ?? user.role ?? null;
  if (role && !["user", "customer"].includes(role)) return false;
  return normalizeMobile(user.phoneNumber) === normalizeMobile(env.appleReviewPhone);
}

/** Inside a request (or job step) made for the review account. */
export function isDemo() {
  return store.getStore()?.demo === true;
}

/** Marks the rest of this request as demo (called by the auth middleware). */
export function enterDemoIfReview(user) {
  if (isReviewUser(user)) store.enterWith({ demo: true });
}

/** Runs fn in demo mode when `demo` is true (jobs and webhooks have no request). */
export function runDemoIf(demo, fn) {
  return demo ? store.run({ demo: true }, fn) : fn();
}
