import { Router } from "express";
import mongoose from "mongoose";
import { asyncHandler } from "../../common/asyncHandler.js";
import { env } from "../../config/env.js";
import { KitchenDish } from "../catalog/catalog.model.js";
import { sharePage } from "./share.page.js";

/** Public pages behind the links the app shares: `shareUrl` (dish) and `shareLink` (invite). */
export const shareRouter = Router();

const baseUrl = () => env.shareBaseUrl || env.publicBaseUrl;

function sendPage(req, res, page, status = 200) {
  // No scripts. form-action/base-uri are closed because the text comes from the menu.
  res.setHeader("Content-Security-Policy", "default-src 'none'; img-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.setHeader("Cache-Control", status === 200 ? "public, max-age=300" : "no-store");
  res.setHeader("Vary", "User-Agent");
  return res.status(status).type("html").send(sharePage({ ...page, userAgent: req.get("user-agent") }));
}

const missingDish = (req, res) => sendPage(req, res, {
  title: "This dish is no longer on the menu",
  description: "See what is cooking today in the Meal Ji app.",
  pageUrl: baseUrl(),
  appPath: "menu",
  buttonLabel: "See today's menu",
}, 404);

shareRouter.get("/dish/:dishId", asyncHandler(async (req, res) => {
  const { dishId } = req.params;
  if (!mongoose.isObjectIdOrHexString(dishId)) return missingDish(req, res);
  const dish = await KitchenDish.findOne({ _id: dishId, isActive: true, approvalStatus: "live" })
    .select("name description images").lean();
  if (!dish) return missingDish(req, res);
  return sendPage(req, res, {
    title: dish.name,
    description: dish.description || "Order it in the Meal Ji app.",
    imageUrl: dish.images?.[0],
    pageUrl: `${baseUrl()}/dish/${dish._id}`,
    appPath: `dish/${dish._id}`,
    buttonLabel: "Open in the Meal Ji app",
  });
}));

shareRouter.get("/invite/:code", (req, res) => {
  const code = /^[A-Z0-9]{4,16}$/i.test(req.params.code) ? req.params.code.toUpperCase() : null;
  return sendPage(req, res, {
    title: code ? `Your invite code is ${code}` : "You're invited to Meal Ji",
    description: code ? "Order home-style meals on Meal Ji and enter this code in the app to earn points." : "Order home-style meals in the Meal Ji app.",
    pageUrl: code ? `${baseUrl()}/invite/${code}` : baseUrl(),
    appPath: "home",
    buttonLabel: "Open the Meal Ji app",
  });
});
