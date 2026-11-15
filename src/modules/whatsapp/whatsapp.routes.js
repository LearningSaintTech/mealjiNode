import { Router } from "express";
import { body, query } from "express-validator";
import { asyncHandler } from "../../common/asyncHandler.js";
import { authFor, idParam, ok, pageQuery, paging } from "../../common/http.js";
import { authMiddleware } from "../../common/middleware/auth.middleware.js";
import { AppError } from "../../common/errors/AppError.js";
import { authorize } from "../../common/middleware/authorize.middleware.js";
import { validate } from "../../common/middleware/validate.js";
import { recordAudit } from "../audit/audit.service.js";
import * as whatsapp from "./whatsapp.service.js";

const actorOf = (req) => ({ userId: req.auth.userId, name: req.auth.user?.name || null });

/** Passes when the person has any one of the permissions. */
const anyOf = (...keys) => (req, res, next) => (keys.some((key) => (req.auth?.permissions || []).includes(key)) ? next() : next(new AppError(403, "You do not have permission to perform this action")));

const admin = Router();
admin.use(authFor(["/whatsapp"], authMiddleware));

admin.get("/whatsapp/overview", anyOf("templates.manage", "tickets.handle", "campaigns.manage"), asyncHandler(async (req, res) => ok(res, await whatsapp.overview(), "WhatsApp.")));

// ---- templates (synced from Meta)
admin.get("/whatsapp/templates", anyOf("templates.manage", "campaigns.manage", "tickets.handle"), query("status").optional().isString(), query("category").optional().isString(), query("q").optional().isString().isLength({ max: 60 }), validate, asyncHandler(async (req, res) => ok(res, await whatsapp.listTemplates(req.query), "WhatsApp templates.")));
admin.post("/whatsapp/templates/sync", authorize("templates.manage"), asyncHandler(async (req, res) => {
  const data = await whatsapp.syncTemplates();
  await recordAudit(req, { action: "whatsapp.templates_synced", entityType: "whatsapp_template", entityId: null, summary: `Synced ${data.synced} WhatsApp templates from Meta`, diff: false });
  return ok(res, data, `Synced ${data.synced} templates.`);
}));
admin.post("/whatsapp/templates/check", anyOf("campaigns.manage", "notifications.send", "tickets.handle"), body("templateName").isString(), body("language").isString(), validate, asyncHandler(async (req, res) => ok(res, await whatsapp.checkWhatsappContent(req.body, { category: req.body.category }), "Looks good.")));

// ---- support inbox
const agent = authorize("tickets.handle");
admin.get("/whatsapp/conversations", agent, pageQuery, query("status").optional().isIn(["open", "resolved", "all"]), query("q").optional().isString().isLength({ max: 60 }), query("mine").optional().isBoolean().toBoolean(), validate, asyncHandler(async (req, res) => {
  const { page, limit } = paging(req.query, { defaultLimit: 30 });
  return ok(res, await whatsapp.listConversations({ ...req.query, actor: actorOf(req), page, limit }), "Conversations.");
}));
admin.post("/whatsapp/conversations", agent, body("phone").isString().isLength({ min: 10, max: 20 }), body("templateName").isString(), body("language").isString(), validate, asyncHandler(async (req, res) => {
  const data = await whatsapp.startConversation(req.body, actorOf(req));
  await recordAudit(req, { action: "whatsapp.conversation_started", entityType: "whatsapp_conversation", entityId: data.conversationId, summary: `Sent template ${req.body.templateName} to ••••${String(req.body.phone).slice(-4)}`, diff: false });
  return ok(res, data, "Sent.", 201);
}));
admin.get("/whatsapp/conversations/:id", agent, idParam(), query("before").optional().isISO8601(), validate, asyncHandler(async (req, res) => ok(res, await whatsapp.getConversation(req.params.id, req.query), "Conversation.")));
admin.patch("/whatsapp/conversations/:id", agent, idParam(), body("status").optional().isIn(["open", "resolved"]), body("assign").optional().isIn(["me", "none"]), validate, asyncHandler(async (req, res) => ok(res, await whatsapp.updateConversation(req.params.id, req.body, actorOf(req)), "Updated.")));
admin.post("/whatsapp/conversations/:id/messages", agent, idParam(), body("text").isString().trim().isLength({ min: 1, max: 4096 }).withMessage("A reply is 1 to 4096 characters"), validate, asyncHandler(async (req, res) => ok(res, await whatsapp.replyText(req.params.id, req.body.text, actorOf(req)), "Sent.", 201)));
admin.post("/whatsapp/conversations/:id/media", agent, idParam(), body("type").isIn(["image", "document", "video"]), body("link").isString(), body("caption").optional().isString().isLength({ max: 1024 }), validate, asyncHandler(async (req, res) => ok(res, await whatsapp.replyMedia(req.params.id, req.body, actorOf(req)), "Sent.", 201)));
admin.post("/whatsapp/conversations/:id/template", agent, idParam(), body("templateName").isString(), body("language").isString(), validate, asyncHandler(async (req, res) => ok(res, await whatsapp.replyTemplate(req.params.id, req.body, actorOf(req)), "Sent.", 201)));

export function mount(app, recordMountPath) {
  app.use("/api/v1/admin", recordMountPath, admin);
}
