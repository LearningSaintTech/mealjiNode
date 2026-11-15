import mongoose from "mongoose";

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * A message template as Meta has it (synced from the WhatsApp Business Account).
 * Only APPROVED templates can be sent; Meta decides the status and the category.
 */
const whatsappTemplateSchema = new mongoose.Schema(
  {
    metaId: { type: String, default: null, index: true },
    name: { type: String, required: true },
    language: { type: String, required: true },
    category: { type: String, default: null }, // MARKETING · UTILITY · AUTHENTICATION
    status: { type: String, default: "PENDING" }, // APPROVED · PENDING · REJECTED · PAUSED · DISABLED · DELETED
    rejectedReason: { type: String, default: null },
    qualityScore: { type: String, default: null },
    paramFormat: { type: String, enum: ["POSITIONAL", "NAMED"], default: "POSITIONAL" },
    header: {
      format: { type: String, default: null }, // TEXT · IMAGE · VIDEO · DOCUMENT · LOCATION
      text: { type: String, default: null },
      hasParam: { type: Boolean, default: false },
      example: { type: String, default: null },
    },
    bodyText: { type: String, default: "" },
    // "1","2"… for positional templates, the names for named ones; one value per entry when sending.
    bodyParams: { type: [String], default: [] },
    bodyExamples: { type: [String], default: [] },
    footerText: { type: String, default: null },
    buttons: {
      type: [{
        _id: false,
        index: Number,
        type: { type: String }, // URL · QUICK_REPLY · COPY_CODE · PHONE_NUMBER · FLOW · OTP
        text: String,
        url: String,
        phone: String,
        needsValue: Boolean, // a value must be given per message (url {{1}}, coupon code)
        subType: String, // url · copy_code · quick_reply (Cloud API button sub_type)
      }],
      default: [],
    },
    components: { type: Mixed, default: [] },
    lastSyncedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
whatsappTemplateSchema.index({ name: 1, language: 1 }, { unique: true });

export const WhatsAppTemplate = mongoose.models.WhatsAppTemplate || mongoose.model("WhatsAppTemplate", whatsappTemplateSchema);

/** One customer's WhatsApp thread with MealJi (support inbox). */
const conversationSchema = new mongoose.Schema(
  {
    waId: { type: String, required: true, unique: true }, // international number, digits only
    phone: { type: String, index: true }, // last 10 digits (how MealJi stores numbers)
    user: { type: ObjectId, ref: "User", default: null, index: true },
    name: { type: String, default: null }, // WhatsApp profile name
    lastInboundAt: { type: Date, default: null }, // the 24-hour customer-service window runs from here
    lastMessageAt: { type: Date, default: null, index: true },
    lastPreview: { type: String, default: "" },
    lastDirection: { type: String, enum: ["in", "out", null], default: null },
    unreadCount: { type: Number, default: 0 },
    status: { type: String, enum: ["open", "resolved"], default: "open", index: true },
    assignedTo: { userId: { type: ObjectId, default: null }, name: { type: String, default: null } },
  },
  { timestamps: true },
);

export const WhatsAppConversation = mongoose.models.WhatsAppConversation || mongoose.model("WhatsAppConversation", conversationSchema);

const messageSchema = new mongoose.Schema(
  {
    conversation: { type: ObjectId, ref: "WhatsAppConversation", required: true, index: true },
    direction: { type: String, enum: ["in", "out"], required: true },
    type: { type: String, default: "text" }, // text · template · image · document · video · audio · button · interactive · location · sticker
    text: { type: String, default: "" },
    media: { id: String, link: String, mimeType: String, filename: String },
    template: { name: String, language: String, variables: [String] },
    wamid: { type: String, default: undefined },
    status: { type: String, default: "sent" }, // received · sent · delivered · read · failed
    error: { type: String, default: null },
    sentBy: { userId: { type: ObjectId, default: null }, name: { type: String, default: null } },
    statusAt: { type: Date, default: null },
  },
  { timestamps: true },
);
messageSchema.index({ wamid: 1 }, { unique: true, sparse: true });
messageSchema.index({ conversation: 1, createdAt: -1 });

export const WhatsAppMessage = mongoose.models.WhatsAppMessage || mongoose.model("WhatsAppMessage", messageSchema);

// ---- approval status of synced templates, cached briefly (read on every WhatsApp send)

const STATUS_TO_APPROVAL = { APPROVED: "approved", PENDING: "pending", IN_APPEAL: "pending", REJECTED: "rejected", PAUSED: "paused", DISABLED: "disabled", DELETED: "disabled" };
export const approvalOf = (metaStatus) => STATUS_TO_APPROVAL[String(metaStatus || "").toUpperCase()] || "pending";

let cache = { at: 0, map: new Map() };
export function clearApprovalCache() {
  cache = { at: 0, map: new Map() };
}

/** "approved" | "pending" | … for a synced template, or null when it was never synced. */
export async function syncedApproval(name, language) {
  if (!name) return null;
  if (Date.now() - cache.at > 60_000) {
    const rows = await WhatsAppTemplate.find({ deletedAt: null }).select("name language status").lean();
    cache = { at: Date.now(), map: new Map(rows.map((row) => [`${row.name}|${row.language}`, approvalOf(row.status)])) };
  }
  return cache.map.get(`${name}|${language || "en"}`) ?? null;
}
