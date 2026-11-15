import crypto from "node:crypto";
import axios from "axios";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { signedJsonHeaders } from "../../infrastructure/awsSigV4.js";

/**
 * Channel adapters. Each `send` returns { ok, providerMessageId?, error?, permanent? }.
 * A channel that is not configured logs the message in development (so flows
 * can be tested) and fails in production.
 */

const http = axios.create({ timeout: 10000 });

function notConfigured(channel, message) {
  if (env.isProd) return { ok: false, error: `${channel} is not configured`, permanent: true };
  logger.info({ channel, to: message.to, title: message.title, body: message.body }, "Message (channel not configured – logged only)");
  return { ok: true, providerMessageId: `dev-${channel}-${crypto.randomBytes(5).toString("hex")}` };
}

// ---- Push (FCM HTTP v1 with a service-account OAuth token)

let fcmToken = null;
let fcmTokenExpiresAt = 0;

async function fcmAccessToken() {
  if (fcmToken && Date.now() < fcmTokenExpiresAt - 60_000) return fcmToken;
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({
    iss: env.fcmClientEmail,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  })).toString("base64url");
  const signature = crypto.createSign("RSA-SHA256").update(`${header}.${claims}`).sign(env.fcmPrivateKey).toString("base64url");
  const response = await http.post("https://oauth2.googleapis.com/token", new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: `${header}.${claims}.${signature}`,
  }));
  fcmToken = response.data.access_token;
  fcmTokenExpiresAt = Date.now() + response.data.expires_in * 1000;
  return fcmToken;
}

export async function sendPush({ token, title, body, imageUrl = null, data = {} }) {
  if (!env.fcmProjectId || !env.fcmClientEmail || !env.fcmPrivateKey) return notConfigured("push", { to: token?.slice(0, 12), title, body });
  try {
    const accessToken = await fcmAccessToken();
    const response = await http.post(
      `https://fcm.googleapis.com/v1/projects/${env.fcmProjectId}/messages:send`,
      {
        message: {
          token,
          notification: { title, body, ...(imageUrl ? { image: imageUrl } : {}) },
          data: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, String(value ?? "")])),
          android: { priority: "high", ...(imageUrl ? { notification: { image: imageUrl } } : {}) },
          // iOS shows the picture only through a notification service extension (mutable-content).
          apns: { payload: { aps: { sound: "default", ...(imageUrl ? { "mutable-content": 1 } : {}) } }, ...(imageUrl ? { fcm_options: { image: imageUrl } } : {}) },
        },
      },
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    return { ok: true, providerMessageId: response.data.name };
  } catch (error) {
    const code = error?.response?.data?.error?.details?.[0]?.errorCode || error?.response?.data?.error?.status;
    const permanent = ["UNREGISTERED", "INVALID_ARGUMENT", "NOT_FOUND"].includes(code);
    return { ok: false, error: code || error.message, permanent, invalidToken: permanent };
  }
}

// ---- WhatsApp (Meta Cloud API, approved templates only)

const graphUrl = (path) => `${env.whatsappApiBase}/${env.whatsappGraphVersion}/${path}`;
const graphAuth = () => ({ headers: { Authorization: `Bearer ${env.whatsappToken}` } });
/** International number for Meta: country code + the 10 digits MealJi stores (full numbers kept as they are). */
export const whatsappAddress = (phone) => {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length === 10 ? `${env.whatsappCountryCode}${digits}` : digits;
};
// Meta errors that will not go away by retrying (not on WhatsApp, re-engagement window closed,
// template paused/missing/parameter mismatch, recipient blocked the business).
const PERMANENT_WA_ERRORS = [131026, 131047, 131051, 131008, 132000, 132001, 132005, 132007, 132012, 132015, 132016, 131050];

async function postWhatsapp(payload, logMessage) {
  if (!env.whatsappToken || !env.whatsappPhoneNumberId) return notConfigured("whatsapp", logMessage);
  try {
    const response = await http.post(graphUrl(`${env.whatsappPhoneNumberId}/messages`), { messaging_product: "whatsapp", recipient_type: "individual", ...payload }, graphAuth());
    return { ok: true, providerMessageId: response.data?.messages?.[0]?.id || null };
  } catch (error) {
    const err = error?.response?.data?.error;
    const code = err?.code;
    return { ok: false, error: err ? `${code}: ${err.error_data?.details || err.message}` : error.message, errorCode: code || null, permanent: PERMANENT_WA_ERRORS.includes(code) };
  }
}

/**
 * An approved template message. `header`: { format: IMAGE|VIDEO|DOCUMENT, link, filename? } or
 * { format: TEXT, text } (only when the template header has a {{1}}); `buttons`: [{ index, subType:
 * url|quick_reply|copy_code, value }] for buttons that take a value. `headerImageUrl` is the older
 * shorthand for an IMAGE header.
 */
export async function sendWhatsapp({ phone, templateName, language = "en", variables = [], variableNames = [], headerImageUrl = null, header = null, buttons = [] }) {
  const components = [];
  const head = header || (headerImageUrl ? { format: "IMAGE", link: headerImageUrl } : null);
  if (head?.format === "TEXT" && head.text) components.push({ type: "header", parameters: [{ type: "text", text: String(head.text).slice(0, 60) }] });
  else if (head?.link && ["IMAGE", "VIDEO", "DOCUMENT"].includes(head.format)) {
    const kind = head.format.toLowerCase();
    components.push({ type: "header", parameters: [{ type: kind, [kind]: { link: head.link, ...(kind === "document" && head.filename ? { filename: head.filename } : {}) } }] });
  }
  if (variables.length) components.push({ type: "body", parameters: variables.map((text, index) => ({ type: "text", ...(variableNames[index] ? { parameter_name: variableNames[index] } : {}), text: String(text ?? "").slice(0, 1000) })) });
  for (const button of buttons || []) {
    if (button?.value == null || button.value === "") continue;
    const parameter = button.subType === "copy_code" ? { type: "coupon_code", coupon_code: String(button.value).slice(0, 15) }
      : button.subType === "quick_reply" ? { type: "payload", payload: String(button.value).slice(0, 128) }
        : { type: "text", text: String(button.value).slice(0, 2000) };
    components.push({ type: "button", sub_type: button.subType || "url", index: String(button.index ?? 0), parameters: [parameter] });
  }
  return postWhatsapp(
    { to: whatsappAddress(phone), type: "template", template: { name: templateName, language: { code: language }, components } },
    { to: phone, title: templateName, body: variables.join(" | ") },
  );
}

/** A free-form text reply. Meta only delivers it inside the 24-hour customer-service window. */
export async function sendWhatsappText({ phone, text, previewUrl = true }) {
  return postWhatsapp({ to: whatsappAddress(phone), type: "text", text: { body: String(text).slice(0, 4096), preview_url: Boolean(previewUrl) } }, { to: phone, title: "text", body: text });
}

/** An image, document, video or audio by public link (inside the 24-hour window). */
export async function sendWhatsappMedia({ phone, type, link, caption = null, filename = null }) {
  if (!["image", "document", "video", "audio"].includes(type)) return { ok: false, error: "Unsupported media type", permanent: true };
  const media = { link, ...(caption && type !== "audio" ? { caption: String(caption).slice(0, 1024) } : {}), ...(filename && type === "document" ? { filename } : {}) };
  return postWhatsapp({ to: whatsappAddress(phone), type, [type]: media }, { to: phone, title: type, body: caption || link });
}

/** Every message template on the WhatsApp Business Account (all pages). */
export async function fetchWhatsappTemplates() {
  if (!env.whatsappToken || !env.whatsappWabaId) {
    const error = new Error("Set WHATSAPP_TOKEN and WHATSAPP_WABA_ID to sync templates from Meta");
    error.notConfigured = true;
    throw error;
  }
  const items = [];
  let url = graphUrl(`${env.whatsappWabaId}/message_templates?fields=id,name,language,category,status,rejected_reason,quality_score,components&limit=100`);
  for (let page = 0; url && page < 50; page += 1) {
    const response = await http.get(url, graphAuth());
    items.push(...(response.data?.data || []));
    url = response.data?.paging?.next || null;
  }
  return items;
}

/** Temporary download link for a media id a customer sent (Meta keeps it for a limited time). */
export async function whatsappMediaUrl(mediaId) {
  if (!env.whatsappToken) return null;
  const response = await http.get(graphUrl(mediaId), graphAuth());
  return response.data?.url || null;
}

export const whatsappConfigured = () => Boolean(env.whatsappToken && env.whatsappPhoneNumberId);

// ---- SMS (2Factor transactional / DLT)

export async function sendSms({ phone, text, dltTemplateId = null, senderId = null }) {
  if (!env.twoFactorApiKey) return notConfigured("sms", { to: phone, title: "SMS", body: text });
  try {
    const params = new URLSearchParams({ module: "TRANS_SMS", apikey: env.twoFactorApiKey, to: phone, from: senderId || env.smsSenderId, msg: text });
    if (dltTemplateId) params.set("templateid", dltTemplateId);
    const response = await http.get(`${env.twoFactorBaseUrl}/API/R1/?${params}`);
    if (response.data?.Status === "Success") return { ok: true, providerMessageId: response.data.Details || null };
    return { ok: false, error: response.data?.Details || "SMS rejected" };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

// ---- Email (Amazon SES v2)

export async function sendEmail({ to, subject, html, text, fromName = null, unsubscribeUrl = null }) {
  if (!env.awsAccessKeyId || !env.awsSecretAccessKey) return notConfigured("email", { to, title: subject, body: text });
  const host = `email.${env.sesRegion}.amazonaws.com`;
  const path = "/v2/email/outbound-emails";
  const from = fromName ? `${fromName} <${env.emailFrom.replace(/^.*<|>$/g, "")}>` : env.emailFrom;
  const payload = {
    FromEmailAddress: from,
    Destination: { ToAddresses: [to] },
    Content: { Simple: { Subject: { Data: subject }, Body: { Html: { Data: html || text || "" }, Text: { Data: text || "" } }, ...(unsubscribeUrl ? { Headers: [{ Name: "List-Unsubscribe", Value: `<${unsubscribeUrl}>` }, { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" }] } : {}) } },
  };
  const body = JSON.stringify(payload);
  try {
    const response = await http.post(`https://${host}${path}`, body, { headers: signedJsonHeaders({ service: "ses", region: env.sesRegion, host, path, body }) });
    return { ok: true, providerMessageId: response.data?.MessageId || null };
  } catch (error) {
    return { ok: false, error: error?.response?.data?.message || error.message };
  }
}

export function channelStatus() {
  return {
    push: Boolean(env.fcmProjectId && env.fcmClientEmail && env.fcmPrivateKey),
    whatsapp: Boolean(env.whatsappToken && env.whatsappPhoneNumberId),
    sms: Boolean(env.twoFactorApiKey),
    email: Boolean(env.awsAccessKeyId && env.awsSecretAccessKey),
    inapp: true,
  };
}
