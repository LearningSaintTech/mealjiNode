// WhatsApp Business: templates synced from Meta, template checks for broadcasts, and the
// support inbox (customer messages, replies inside the 24-hour window, template fallback).
import { AppError } from "../../common/errors/AppError.js";
import { objectId } from "../../common/http.js";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { fetchWhatsappTemplates, sendWhatsapp, sendWhatsappMedia, sendWhatsappText, whatsappAddress, whatsappConfigured } from "../notification/channels.js";
import { NotificationTemplate } from "../notification/notification.model.js";
import { placeholders, PERSONAL_VARIABLES, render } from "../notification/personalize.js";
import { User } from "../user/user.model.js";
import { approvalOf, clearApprovalCache, WhatsAppConversation, WhatsAppMessage, WhatsAppTemplate } from "./whatsapp.model.js";

export const WINDOW_MS = 24 * 3600_000;
const MEDIA_FORMATS = ["IMAGE", "VIDEO", "DOCUMENT"];
const KNOWN_VARIABLES = new Set([...PERSONAL_VARIABLES.map((item) => item.key), "couponCode"]);

// ------------------------------------------------------------------ templates

/** Distinct parameters in Meta template text: ["1","2"] or ["first_name", …], in order of first use. */
export function templateParams(text = "") {
  const seen = [];
  for (const match of String(text).matchAll(/\{\{\s*([\w]+)\s*\}\}/g)) if (!seen.includes(match[1])) seen.push(match[1]);
  return seen.every((key) => /^\d+$/.test(key)) ? seen.sort((a, b) => Number(a) - Number(b)) : seen;
}

/** Meta's template JSON -> what MealJi keeps (header, body params, buttons that need a value). */
export function parseTemplate(item) {
  const components = item.components || [];
  const header = components.find((part) => part.type === "HEADER");
  const body = components.find((part) => part.type === "BODY");
  const footer = components.find((part) => part.type === "FOOTER");
  const buttonBlock = components.find((part) => part.type === "BUTTONS");
  const bodyText = body?.text || "";
  const params = templateParams(bodyText);
  const examples = item.parameter_format === "NAMED"
    ? (body?.example?.body_text_named_params || []).map((row) => row.example)
    : body?.example?.body_text?.[0] || [];
  return {
    metaId: item.id || null,
    name: item.name,
    language: item.language,
    category: item.category || null,
    status: item.status || "PENDING",
    rejectedReason: item.rejected_reason && item.rejected_reason !== "NONE" ? item.rejected_reason : null,
    qualityScore: item.quality_score?.score || null,
    paramFormat: item.parameter_format === "NAMED" ? "NAMED" : "POSITIONAL",
    header: header
      ? { format: header.format || "TEXT", text: header.text || null, hasParam: header.format === "TEXT" && /\{\{/.test(header.text || ""), example: header.example?.header_handle?.[0] || header.example?.header_text?.[0] || null }
      : { format: null, text: null, hasParam: false, example: null },
    bodyText,
    bodyParams: params,
    bodyExamples: examples.map(String),
    footerText: footer?.text || null,
    buttons: (buttonBlock?.buttons || []).map((button, index) => {
      const urlParam = button.type === "URL" && /\{\{/.test(button.url || "");
      return {
        index,
        type: button.type,
        text: button.text || null,
        url: button.url || null,
        phone: button.phone_number || null,
        needsValue: urlParam || button.type === "COPY_CODE",
        subType: button.type === "URL" ? "url" : button.type === "COPY_CODE" ? "copy_code" : button.type === "QUICK_REPLY" ? "quick_reply" : null,
      };
    }),
    components,
  };
}

function toTemplate(doc) {
  return {
    templateId: String(doc._id),
    metaId: doc.metaId,
    name: doc.name,
    language: doc.language,
    category: doc.category,
    status: doc.status,
    approval: approvalOf(doc.status),
    rejectedReason: doc.rejectedReason,
    qualityScore: doc.qualityScore,
    paramFormat: doc.paramFormat,
    header: doc.header,
    bodyText: doc.bodyText,
    bodyParams: doc.bodyParams,
    bodyExamples: doc.bodyExamples,
    footerText: doc.footerText,
    buttons: doc.buttons,
    lastSyncedAt: doc.lastSyncedAt,
    updatedAt: doc.updatedAt,
  };
}

/** Keeps the MealJi notification templates that use this WhatsApp template in step with Meta. */
async function mirrorApproval(name, language, metaStatus) {
  await NotificationTemplate.updateMany(
    { "channels.whatsapp.providerTemplateName": name, $or: [{ "channels.whatsapp.language": language }, ...(language.startsWith("en") ? [{ "channels.whatsapp.language": { $in: [null, "en"] } }] : [])] },
    { $set: { "channels.whatsapp.approvalStatus": approvalOf(metaStatus) } },
  );
}

/** Reads every template from Meta and stores it; templates gone from Meta are marked deleted. */
export async function syncTemplates() {
  let items;
  try {
    items = await fetchWhatsappTemplates();
  } catch (err) {
    if (err.notConfigured) throw new AppError(409, err.message);
    const meta = err?.response?.data?.error;
    throw new AppError(502, `Meta did not return the templates: ${meta?.message || err.message}`, null, { expose: true });
  }
  const now = new Date();
  const seen = [];
  for (const item of items) {
    if (!item?.name || !item?.language) continue;
    const parsed = parseTemplate(item);
    seen.push(`${parsed.name}|${parsed.language}`);
    await WhatsAppTemplate.updateOne({ name: parsed.name, language: parsed.language }, { $set: { ...parsed, lastSyncedAt: now, deletedAt: null } }, { upsert: true });
    await mirrorApproval(parsed.name, parsed.language, parsed.status);
  }
  const stale = (await WhatsAppTemplate.find({ deletedAt: null }).select("name language").lean()).filter((row) => !seen.includes(`${row.name}|${row.language}`));
  if (stale.length) {
    await WhatsAppTemplate.updateMany({ _id: { $in: stale.map((row) => row._id) } }, { $set: { status: "DELETED", deletedAt: now } });
    for (const row of stale) await mirrorApproval(row.name, row.language, "DELETED");
  }
  clearApprovalCache();
  const counts = await WhatsAppTemplate.aggregate([{ $match: { deletedAt: null } }, { $group: { _id: "$status", total: { $sum: 1 } } }]);
  return { synced: seen.length, removed: stale.length, byStatus: Object.fromEntries(counts.map((row) => [row._id, row.total])), syncedAt: now };
}

export async function listTemplates({ status, category, q } = {}) {
  const filter = { deletedAt: null };
  if (status) filter.status = String(status).toUpperCase();
  if (category) filter.category = String(category).toUpperCase();
  if (q) filter.name = { $regex: String(q).replace(/[^\w]/g, ""), $options: "i" };
  return (await WhatsAppTemplate.find(filter).sort({ status: 1, name: 1 }).lean()).map(toTemplate);
}

/** Meta webhook `message_template_status_update` (approved, rejected, paused…) and category changes. */
export async function applyTemplateUpdate(field, value = {}) {
  const name = value.message_template_name;
  const language = value.message_template_language;
  const filter = value.message_template_id ? { $or: [{ metaId: String(value.message_template_id) }, ...(name && language ? [{ name, language }] : [])] } : { name, language };
  if (!filter.$or && !(name && language)) return { updated: false };
  const set = {};
  if (field === "message_template_status_update" && value.event) {
    set.status = String(value.event).toUpperCase() === "FLAGGED" ? "PAUSED" : String(value.event).toUpperCase();
    set.rejectedReason = value.reason && value.reason !== "NONE" ? value.reason : null;
  }
  if (field === "template_category_update" && value.new_category) set.category = value.new_category;
  if (field === "message_template_quality_update" && value.new_quality_score) set.qualityScore = value.new_quality_score;
  if (!Object.keys(set).length) return { updated: false };
  const doc = await WhatsAppTemplate.findOneAndUpdate(filter, { $set: set }, { new: true });
  if (!doc && name && language && set.status) {
    // Not synced yet: keep what Meta told us; the next sync fills in the content.
    await WhatsAppTemplate.create({ name, language, metaId: value.message_template_id ? String(value.message_template_id) : null, ...set });
  }
  if (set.status) await mirrorApproval(doc?.name || name, doc?.language || language, set.status);
  clearApprovalCache();
  return { updated: true };
}

const httpsLink = (value) => {
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" || (!env.isProd && url.protocol === "http:");
  } catch {
    return false;
  }
};

/**
 * Checks a template message against the synced, approved template: one value per body
 * parameter, the header media/text it needs and button values. Values may use the personal
 * variables ({{user.firstName}}…), filled per person when sent. Throws 422 with every problem.
 */
export async function checkWhatsappContent(input = {}, { category = "marketing" } = {}) {
  const name = String(input.templateName || "").trim();
  const language = String(input.language || "").trim();
  if (!name || !language) throw new AppError(422, "Choose a WhatsApp template", [{ field: "whatsapp.templateName", message: "Choose a WhatsApp template" }]);
  const template = await WhatsAppTemplate.findOne({ name, language, deletedAt: null }).lean();
  if (!template) throw new AppError(422, `Template ${name} (${language}) is not synced from Meta. Sync templates first.`);
  if (template.status !== "APPROVED") throw new AppError(409, `Template ${name} is ${template.status.toLowerCase()} on Meta; only approved templates can be sent`);
  if (category === "transactional" && template.category === "MARKETING") {
    throw new AppError(422, "This is a marketing template: send it as a marketing message (consent, quiet hours and caps apply)");
  }
  const errors = [];
  const variables = (Array.isArray(input.variables) ? input.variables : []).map((value) => String(value ?? "").trim());
  if (variables.length !== template.bodyParams.length) errors.push({ field: "whatsapp.variables", message: `This template needs ${template.bodyParams.length} value(s), got ${variables.length}` });
  variables.forEach((value, index) => {
    if (!value) errors.push({ field: `whatsapp.variables.${index}`, message: `Fill in {{${template.bodyParams[index] ?? index + 1}}}` });
    if (value.length > 1000) errors.push({ field: `whatsapp.variables.${index}`, message: "A value is up to 1000 characters" });
    if (/[\n\t]| {5,}/.test(value)) errors.push({ field: `whatsapp.variables.${index}`, message: "Meta does not allow new lines, tabs or 5+ spaces in a value" });
  });
  let header = null;
  const format = template.header?.format;
  if (MEDIA_FORMATS.includes(format)) {
    const link = String(input.header?.link || "").trim();
    if (!link) errors.push({ field: "whatsapp.header.link", message: `This template has a ${format.toLowerCase()} header: upload one` });
    else if (!httpsLink(link)) errors.push({ field: "whatsapp.header.link", message: "Header media must be an https link" });
    else header = { format, link, ...(format === "DOCUMENT" && input.header?.filename ? { filename: String(input.header.filename).slice(0, 120) } : {}) };
  } else if (format === "TEXT" && template.header.hasParam) {
    const text = String(input.header?.text || "").trim();
    if (!text) errors.push({ field: "whatsapp.header.text", message: "Fill in the header value" });
    else header = { format: "TEXT", text: text.slice(0, 60) };
  }
  const buttons = [];
  for (const button of template.buttons || []) {
    if (!button.needsValue) continue;
    const given = (input.buttons || []).find((item) => Number(item?.index) === button.index);
    const value = String(given?.value ?? "").trim();
    if (!value) errors.push({ field: `whatsapp.buttons.${button.index}`, message: `Fill in the value for button “${button.text || button.type}”` });
    else if (button.subType === "copy_code" && value.length > 15) errors.push({ field: `whatsapp.buttons.${button.index}`, message: "A coupon code is up to 15 characters" });
    else buttons.push({ index: button.index, subType: button.subType, value });
  }
  const unknown = [...placeholders([variables, header?.text || "", buttons.map((item) => item.value)])].filter((path) => !KNOWN_VARIABLES.has(path));
  if (unknown.length) errors.push({ field: "whatsapp.variables", message: `Unknown variable ${unknown.map((path) => `{{${path}}}`).join(", ")}` });
  if (errors.length) throw new AppError(422, "Validation failed", errors);
  return {
    templateName: name,
    language,
    category: template.category,
    paramFormat: template.paramFormat,
    variableNames: template.paramFormat === "NAMED" ? template.bodyParams : [],
    variables,
    header,
    buttons,
    bodyText: template.bodyText,
    bodyParams: template.bodyParams,
  };
}

/** The template body with values filled in (the support inbox shows what was sent). */
export function previewBody(bodyText, params, variables) {
  let text = String(bodyText || "");
  params.forEach((key, index) => {
    text = text.split(`{{${key}}}`).join(variables[index] ?? "");
  });
  return text;
}

/** Sends checked content (from checkWhatsappContent) to one number, filling personal variables. */
export function sendChecked(content, phone, data = {}) {
  const fill = (value) => render(String(value ?? ""), data) || " ";
  return sendWhatsapp({
    phone,
    templateName: content.templateName,
    language: content.language,
    variables: (content.variables || []).map(fill),
    variableNames: content.variableNames || [],
    header: content.header ? { ...content.header, ...(content.header.text ? { text: fill(content.header.text) } : {}) } : null,
    buttons: (content.buttons || []).map((button) => ({ ...button, value: fill(button.value) })),
  });
}

// ------------------------------------------------------------------ inbox

const last10 = (value) => String(value || "").replace(/\D/g, "").slice(-10);
const windowOpen = (conversation, now = Date.now()) => Boolean(conversation.lastInboundAt && now - new Date(conversation.lastInboundAt).getTime() < WINDOW_MS);

function toConversation(doc) {
  const user = doc.user && typeof doc.user === "object" && doc.user._id ? doc.user : null;
  return {
    conversationId: String(doc._id),
    waId: doc.waId,
    phone: doc.phone,
    name: doc.name || user?.name || null,
    userId: user ? String(user._id) : doc.user ? String(doc.user) : null,
    userName: user?.name || null,
    lastInboundAt: doc.lastInboundAt,
    lastMessageAt: doc.lastMessageAt,
    lastPreview: doc.lastPreview,
    lastDirection: doc.lastDirection,
    unreadCount: doc.unreadCount,
    status: doc.status,
    assignedTo: doc.assignedTo?.userId ? { userId: String(doc.assignedTo.userId), name: doc.assignedTo.name } : null,
    windowOpen: windowOpen(doc),
    windowClosesAt: doc.lastInboundAt ? new Date(new Date(doc.lastInboundAt).getTime() + WINDOW_MS) : null,
  };
}

function toMessage(doc) {
  return {
    messageId: String(doc._id),
    direction: doc.direction,
    type: doc.type,
    text: doc.text,
    media: doc.media?.id || doc.media?.link ? doc.media : null,
    template: doc.template?.name ? doc.template : null,
    status: doc.status,
    error: doc.error,
    sentBy: doc.sentBy?.name ? doc.sentBy.name : null,
    createdAt: doc.createdAt,
    statusAt: doc.statusAt,
  };
}

function inboundText(message) {
  switch (message.type) {
    case "text": return message.text?.body || "";
    case "button": return message.button?.text || "";
    case "interactive": return message.interactive?.button_reply?.title || message.interactive?.list_reply?.title || "";
    case "image": case "video": case "document": return message[message.type]?.caption || message.document?.filename || `[${message.type}]`;
    case "audio": return "[voice message]";
    case "sticker": return "[sticker]";
    case "location": return `[location] ${message.location?.name || ""} ${message.location?.latitude ?? ""},${message.location?.longitude ?? ""}`.trim();
    case "contacts": return "[contact card]";
    case "reaction": return `[reaction ${message.reaction?.emoji || ""}]`;
    default: return `[${message.type || "message"}]`;
  }
}

/** A customer's message from the webhook: stored on their conversation (opens the 24-hour window). */
export async function recordInbound(message, contacts = []) {
  if (!message?.from || !message?.id) return null;
  const waId = String(message.from).replace(/\D/g, "");
  const phone = last10(waId);
  const at = message.timestamp ? new Date(Number(message.timestamp) * 1000) : new Date();
  const profileName = contacts.find((contact) => String(contact.wa_id) === waId)?.profile?.name || null;
  const user = await User.findOne({ phoneNumber: phone, deletedAt: null }).select("_id").lean();
  const text = inboundText(message).slice(0, 4096);
  const mediaPart = ["image", "video", "document", "audio", "sticker"].includes(message.type) ? message[message.type] : null;
  const conversation = await WhatsAppConversation.findOneAndUpdate(
    { waId },
    {
      $set: { phone, lastInboundAt: at, lastMessageAt: at, lastPreview: text.slice(0, 140), lastDirection: "in", status: "open", ...(profileName ? { name: profileName } : {}), ...(user ? { user: user._id } : {}) },
      $inc: { unreadCount: 1 },
    },
    { upsert: true, new: true },
  );
  try {
    await WhatsAppMessage.create({
      conversation: conversation._id,
      direction: "in",
      type: message.type || "text",
      text,
      ...(mediaPart ? { media: { id: mediaPart.id, mimeType: mediaPart.mime_type, filename: mediaPart.filename } } : {}),
      wamid: message.id,
      status: "received",
      createdAt: at,
    });
  } catch (err) {
    if (err?.code === 11000) {
      // Meta re-sent a message we already have: undo the double count.
      await WhatsAppConversation.updateOne({ _id: conversation._id, unreadCount: { $gt: 0 } }, { $inc: { unreadCount: -1 } });
      return toConversation(conversation);
    }
    throw err;
  }
  return toConversation(conversation);
}

const STATUS_RANK = { sent: 1, delivered: 2, read: 3 };

/** Delivery receipts for inbox replies (sent → delivered → read, or failed). */
export async function recordStatus(status) {
  if (!status?.id) return;
  const message = await WhatsAppMessage.findOne({ wamid: status.id }).select("status").lean();
  if (!message) return;
  const next = status.status;
  if (next === "failed") {
    await WhatsAppMessage.updateOne({ _id: message._id }, { $set: { status: "failed", error: status.errors?.[0]?.error_data?.details || status.errors?.[0]?.title || "failed", statusAt: new Date() } });
  } else if ((STATUS_RANK[next] || 0) > (STATUS_RANK[message.status] || 0)) {
    await WhatsAppMessage.updateOne({ _id: message._id }, { $set: { status: next, statusAt: new Date() } });
  }
}

export async function listConversations({ status, q, mine, actor, page = 1, limit = 30 } = {}) {
  const filter = {};
  if (status && status !== "all") filter.status = status;
  if (mine && actor?.userId) filter["assignedTo.userId"] = objectId(actor.userId, "user ID");
  if (q) {
    const term = String(q).trim();
    const digits = term.replace(/\D/g, "");
    filter.$or = [{ name: { $regex: term.replace(/[^\w ]/g, ""), $options: "i" } }, ...(digits.length >= 3 ? [{ phone: { $regex: digits } }] : [])];
  }
  const [items, total, unread] = await Promise.all([
    WhatsAppConversation.find(filter).sort({ lastMessageAt: -1 }).skip((page - 1) * limit).limit(limit).populate("user", "name").lean(),
    WhatsAppConversation.countDocuments(filter),
    WhatsAppConversation.countDocuments({ unreadCount: { $gt: 0 }, status: "open" }),
  ]);
  return { items: items.map(toConversation), total, page, limit, unreadConversations: unread };
}

async function conversationOf(id) {
  const conversation = await WhatsAppConversation.findById(objectId(id, "conversation ID")).populate("user", "name phoneNumber").lean();
  if (!conversation) throw new AppError(404, "Conversation not found");
  return conversation;
}

/** The thread (latest 200 messages, oldest first); opening it marks it read. */
export async function getConversation(id, { before = null } = {}) {
  const conversation = await conversationOf(id);
  const filter = { conversation: conversation._id, ...(before ? { createdAt: { $lt: new Date(before) } } : {}) };
  const messages = await WhatsAppMessage.find(filter).sort({ createdAt: -1 }).limit(200).lean();
  if (conversation.unreadCount) await WhatsAppConversation.updateOne({ _id: conversation._id }, { $set: { unreadCount: 0 } });
  return { ...toConversation({ ...conversation, unreadCount: 0 }), messages: messages.reverse().map(toMessage) };
}

async function storeOutbound(conversation, result, fields, actor) {
  const now = new Date();
  const doc = await WhatsAppMessage.create({
    conversation: conversation._id,
    direction: "out",
    ...fields,
    wamid: result.ok && result.providerMessageId ? result.providerMessageId : undefined,
    status: result.ok ? "sent" : "failed",
    error: result.ok ? null : result.error || "failed",
    sentBy: { userId: actor?.userId || null, name: actor?.name || null },
  });
  if (result.ok) await WhatsAppConversation.updateOne({ _id: conversation._id }, { $set: { lastMessageAt: now, lastPreview: String(fields.text || "").slice(0, 140), lastDirection: "out", unreadCount: 0 } });
  if (!result.ok) throw new AppError(502, `WhatsApp did not send it: ${result.error || "unknown error"}`, [{ field: "message", message: result.error || "failed" }], { expose: true });
  return toMessage(doc.toObject());
}

function needsWindow(conversation) {
  if (!windowOpen(conversation)) {
    throw new AppError(409, "The 24-hour window is closed: the customer has not written in the last 24 hours, so only an approved template can be sent.");
  }
}

/** A free-form reply (only inside the 24-hour window). */
export async function replyText(id, text, actor) {
  const conversation = await conversationOf(id);
  needsWindow(conversation);
  const body = String(text || "").trim();
  if (!body || body.length > 4096) throw new AppError(422, "A reply is 1 to 4096 characters");
  const result = await sendWhatsappText({ phone: conversation.waId, text: body });
  return storeOutbound(conversation, result, { type: "text", text: body }, actor);
}

/** An image, document or video reply by link (only inside the 24-hour window). */
export async function replyMedia(id, { type, link, caption, filename }, actor) {
  const conversation = await conversationOf(id);
  needsWindow(conversation);
  if (!["image", "document", "video"].includes(type)) throw new AppError(422, "Send an image, document or video");
  if (!httpsLink(link)) throw new AppError(422, "The file must be an https link");
  const result = await sendWhatsappMedia({ phone: conversation.waId, type, link, caption, filename });
  return storeOutbound(conversation, result, { type, text: caption || filename || `[${type}]`, media: { link, filename: filename || null } }, actor);
}

async function userData(userId) {
  if (!userId) return { user: { firstName: "there", name: "" } };
  const user = await User.findById(userId).lean();
  if (!user) return { user: { firstName: "there", name: "" } };
  const { userVariables } = await import("../notification/personalize.js");
  return { user: userVariables(user, null) };
}

/** An approved template (any time; the way to reach someone outside the 24-hour window). */
export async function replyTemplate(id, input, actor) {
  const conversation = await conversationOf(id);
  const content = await checkWhatsappContent(input, { category: input.category === "transactional" ? "transactional" : "marketing" });
  const data = await userData(conversation.user?._id || conversation.user);
  const result = await sendChecked(content, conversation.waId, data);
  const filled = content.variables.map((value) => render(value, data));
  return storeOutbound(conversation, result, { type: "template", text: previewBody(content.bodyText, content.bodyParams, filled), template: { name: content.templateName, language: content.language, variables: filled } }, actor);
}

/** Starts a thread with a number (a customer or not) by sending an approved template. */
export async function startConversation({ phone, ...input }, actor) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) throw new AppError(422, "Enter a mobile number");
  const waId = whatsappAddress(digits);
  const user = await User.findOne({ phoneNumber: last10(digits), deletedAt: null }).select("_id name").lean();
  const conversation = await WhatsAppConversation.findOneAndUpdate(
    { waId },
    { $setOnInsert: { waId, phone: last10(digits), user: user?._id || null, name: user?.name || null, status: "open" } },
    { upsert: true, new: true },
  );
  const message = await replyTemplate(String(conversation._id), input, actor);
  return { conversationId: String(conversation._id), message };
}

export async function updateConversation(id, { status, assign }, actor) {
  const conversation = await conversationOf(id);
  const set = {};
  if (status) {
    if (!["open", "resolved"].includes(status)) throw new AppError(422, "Status: open or resolved");
    set.status = status;
  }
  if (assign === "me") set.assignedTo = { userId: objectId(actor.userId, "user ID"), name: actor.name || null };
  if (assign === "none") set.assignedTo = { userId: null, name: null };
  await WhatsAppConversation.updateOne({ _id: conversation._id }, { $set: set });
  return toConversation({ ...conversation, ...set });
}

// ------------------------------------------------------------------ status

export async function overview() {
  const [templates, approved, lastSync, open, unread] = await Promise.all([
    WhatsAppTemplate.countDocuments({ deletedAt: null }),
    WhatsAppTemplate.countDocuments({ deletedAt: null, status: "APPROVED" }),
    WhatsAppTemplate.findOne({ lastSyncedAt: { $ne: null } }).sort({ lastSyncedAt: -1 }).select("lastSyncedAt").lean(),
    WhatsAppConversation.countDocuments({ status: "open" }),
    WhatsAppConversation.countDocuments({ status: "open", unreadCount: { $gt: 0 } }),
  ]);
  return {
    configured: { sending: whatsappConfigured(), templateSync: Boolean(env.whatsappToken && env.whatsappWabaId), webhookSecret: Boolean(env.whatsappAppSecret), verifyToken: Boolean(env.whatsappVerifyToken) },
    phoneNumberId: env.whatsappPhoneNumberId ? `••••${String(env.whatsappPhoneNumberId).slice(-4)}` : null,
    wabaId: env.whatsappWabaId ? `••••${String(env.whatsappWabaId).slice(-4)}` : null,
    graphVersion: env.whatsappGraphVersion,
    webhookUrl: `${env.publicBaseUrl}/api/v1/webhooks/whatsapp`,
    templates: { total: templates, approved, lastSyncedAt: lastSync?.lastSyncedAt || null },
    inbox: { open, unread },
  };
}

export const logWebhookError = (err, field) => logger.warn({ err: err.message, field }, "WhatsApp webhook item failed");
