import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../../common/errors/AppError.js";
import { env, rootDir } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { presignS3, presignS3Put } from "../../infrastructure/awsSigV4.js";

// Uploads go straight from the client to storage: the API hands out a
// short-lived, single-purpose upload URL and the final public URL.

export const UPLOAD_PURPOSES = {
  avatar: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 2 * 1024 * 1024 },
  dish: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 5 * 1024 * 1024 },
  banner: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 5 * 1024 * 1024 },
  kitchen: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 5 * 1024 * 1024 },
  content: { types: ["image/jpeg", "image/png", "image/webp", "image/svg+xml"], maxBytes: 5 * 1024 * 1024 },
  // Pictures in push and inbox messages (FCM shows up to 1 MB reliably; keep them small).
  notification: { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 1024 * 1024 },
  ticket: { types: ["image/jpeg", "image/png", "image/webp", "application/pdf"], maxBytes: 5 * 1024 * 1024 },
  import: { types: ["text/csv"], maxBytes: 10 * 1024 * 1024 },
  // WhatsApp template headers and inbox replies (Meta fetches them: JPG/PNG 5 MB, MP4 16 MB, PDF).
  whatsapp: { types: ["image/jpeg", "image/png", "video/mp4", "application/pdf"], maxBytes: 16 * 1024 * 1024 },
};

const EXT = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp", "image/svg+xml": "svg", "application/pdf": "pdf", "text/csv": "csv", "video/mp4": "mp4" };
export const LOCAL_DIR = path.join(rootDir, "uploads");

function token(key, contentType, expiresAt) {
  return crypto.createHmac("sha256", env.storageSecret).update(`${key}|${contentType}|${expiresAt}`).digest("hex");
}

export function publicUrl(key) {
  if (env.storageDriver === "s3" && env.cdnBaseUrl) return `${env.cdnBaseUrl}/${key}`;
  return `${env.publicBaseUrl}/files/${key}`;
}

/** The storage key for a path inside MealJi's folder (S3_KEY_PREFIX on S3). */
export function storageKey(relativeKey) {
  return env.storageDriver === "s3" && env.s3KeyPrefix ? `${env.s3KeyPrefix}/${relativeKey}` : relativeKey;
}

// Files anyone may open by link (menu and profile pictures). Support attachments and
// staff imports are private: they are only handed out as short-lived signed links
// to people allowed to see them.
const PUBLIC_PURPOSES = new Set(["avatar", "dish", "banner", "kitchen", "content", "notification", "whatsapp"]);
const purposeOf = (key) => (env.s3KeyPrefix && key.startsWith(`${env.s3KeyPrefix}/`) ? key.slice(env.s3KeyPrefix.length + 1) : key).split("/")[0];

/** A short-lived link that serves a stored file (the /files route on S3 without a CDN). */
export function signedFileUrl(key, expiresSec = 3600, { allowPrivate = false } = {}) {
  if (key.includes("..")) throw new AppError(400, "Invalid key");
  if (env.s3KeyPrefix && !key.startsWith(`${env.s3KeyPrefix}/`)) throw new AppError(404, "Not found");
  if (!allowPrivate && !PUBLIC_PURPOSES.has(purposeOf(key))) throw new AppError(404, "Not found");
  return presignS3({ method: "GET", key, expiresSec });
}

/** The storage key behind one of our file URLs (or null). */
export function keyFromUrl(url) {
  const value = String(url || "");
  for (const prefix of [publicUrl(""), env.cdnBaseUrl ? `${env.cdnBaseUrl}/` : null].filter(Boolean)) {
    if (value.startsWith(prefix)) return decodeURIComponent(value.slice(prefix.length).split("?")[0]);
  }
  return null;
}

/**
 * A support attachment the caller uploaded themselves: stored under
 * `ticket/<their id>/`. Anything else (someone else's file, another purpose,
 * an outside link) is refused, so a ticket can never hand out a signed link
 * to a file the person did not upload.
 */
export function assertOwnTicketFile(url, userId) {
  const value = assertOwnFileUrl(url, "Attachment");
  if (!value) return null;
  const key = keyFromUrl(value);
  const relative = key && env.storageDriver === "s3" && env.s3KeyPrefix && key.startsWith(`${env.s3KeyPrefix}/`) ? key.slice(env.s3KeyPrefix.length + 1) : key;
  if (!relative || !relative.startsWith(`ticket/${String(userId)}/`)) throw new AppError(422, "Attach files you uploaded for this ticket");
  return value;
}

/** A private file (support attachment) as a 1-hour signed link; other storage keeps its URL. */
export function privateFileLink(url) {
  const key = keyFromUrl(url);
  if (!key || env.storageDriver !== "s3") return url;
  try {
    return signedFileUrl(key, 3600, { allowPrivate: true });
  } catch {
    return url;
  }
}

/**
 * Checks a file the app uploaded straight to S3 before it is saved on a record:
 * the presigned PUT cannot limit the size, so an oversized object is deleted and refused.
 */
export async function assertUploadedSize(url, purpose) {
  if (!url || env.storageDriver !== "s3") return url;
  const key = keyFromUrl(url);
  const rule = UPLOAD_PURPOSES[purpose];
  if (!key || !rule) return url;
  let response;
  try {
    response = await fetch(presignS3({ method: "HEAD", key, expiresSec: 60 }), { method: "HEAD", signal: AbortSignal.timeout(5000) });
  } catch {
    return url; // storage not reachable: keep the upload (it was checked when the link was made)
  }
  if (response.status === 404) throw new AppError(422, "The upload did not finish. Please try again.");
  const bytes = Number(response.headers.get("content-length") || 0);
  if (bytes > rule.maxBytes) {
    await fetch(presignS3({ method: "DELETE", key, expiresSec: 60 }), { method: "DELETE", signal: AbortSignal.timeout(5000) }).catch(() => {});
    throw new AppError(422, `File must be under ${Math.round(rule.maxBytes / 1024 / 1024)} MB`);
  }
  return url;
}

/**
 * Server-side upload (seed data, imports): stores `body` at `key` unless an
 * object is already there. Returns the public URL.
 */
export async function putFile(key, body, contentType, { overwrite = false } = {}) {
  if (env.storageDriver === "s3") {
    if (!overwrite) {
      const head = await fetch(presignS3({ method: "HEAD", key, expiresSec: 120 }), { method: "HEAD", signal: AbortSignal.timeout(10_000) });
      if (head.ok) return publicUrl(key);
    }
    const res = await fetch(presignS3Put({ key, contentType, expiresSec: 600 }), { method: "PUT", headers: { "Content-Type": contentType }, body, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) {
      logger.error({ status: res.status, key }, "Storage upload failed");
      throw new AppError(502, "Storage upload failed");
    }
    return publicUrl(key);
  }
  const target = path.join(LOCAL_DIR, ...key.split("/"));
  if (!overwrite && await fs.stat(target).then(() => true, () => false)) return publicUrl(key);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, body);
  return publicUrl(key);
}

export function presignUpload({ purpose, contentType: rawContentType, size, ownerId }) {
  let contentType = String(rawContentType || "").toLowerCase().trim();
  if (contentType === "image/jpg" || contentType === "image/pjpeg") {
    contentType = "image/jpeg";
  }
  const rule = UPLOAD_PURPOSES[purpose];
  if (!rule) throw new AppError(422, "Unknown upload purpose");
  if (!rule.types.includes(contentType)) throw new AppError(422, `Allowed file types: ${rule.types.join(", ")}`);
  if (!Number.isInteger(size) || size <= 0 || size > rule.maxBytes) {
    throw new AppError(422, `File must be under ${Math.round(rule.maxBytes / 1024 / 1024)} MB`);
  }
  const key = storageKey(`${purpose}/${String(ownerId || "anon")}/${Date.now().toString(36)}-${crypto.randomBytes(6).toString("hex")}.${EXT[contentType]}`);
  const expiresAt = Date.now() + 10 * 60 * 1000;
  const uploadUrl = env.storageDriver === "s3"
    ? presignS3Put({ key, contentType, expiresSec: 600 })
    : `${env.publicBaseUrl}/api/v1/uploads/local/${key}?expires=${expiresAt}&token=${token(key, contentType, expiresAt)}`;
  return {
    key,
    method: "PUT",
    uploadUrl,
    headers: { "Content-Type": contentType },
    fileUrl: publicUrl(key),
    maxBytes: rule.maxBytes,
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

// Development driver: stores the PUT body after checking the signed token.
export async function storeLocalUpload({ key, contentType, expires, providedToken, body }) {
  if (env.storageDriver !== "local") throw new AppError(404, "Not found");
  const expiresAt = Number(expires);
  if (!expiresAt || expiresAt < Date.now()) throw new AppError(403, "This upload link has expired");
  const expected = token(key, contentType, expiresAt);
  if (!providedToken || providedToken.length !== expected.length
    || !crypto.timingSafeEqual(Buffer.from(providedToken), Buffer.from(expected))) {
    throw new AppError(403, "Invalid upload link");
  }
  const purpose = key.split("/")[0];
  const rule = UPLOAD_PURPOSES[purpose];
  if (!rule || !Buffer.isBuffer(body) || !body.length || body.length > rule.maxBytes) throw new AppError(422, "Invalid file");
  if (key.includes("..")) throw new AppError(400, "Invalid key");
  const target = path.join(LOCAL_DIR, ...key.split("/"));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, body);
  return { key, fileUrl: publicUrl(key), bytes: body.length };
}

// Accepts only URLs this storage produced (or empty), so records never point at arbitrary hosts.
export function assertOwnFileUrl(url, label = "Image") {
  if (url == null || url === "") return null;
  const value = String(url);
  // Our storage, our CDN, or the hosted demo seed images — never another site, in any environment.
  const allowed = [publicUrl(""), env.cdnBaseUrl ? `${env.cdnBaseUrl}/` : null, env.seedImageBaseUrl ? `${env.seedImageBaseUrl}/` : null].filter(Boolean);
  if (!allowed.some((prefix) => value.startsWith(prefix))) throw new AppError(422, `${label} must be uploaded through MealJi`);
  return value;
}
