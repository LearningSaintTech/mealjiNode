import { createHash } from "node:crypto";

export const ANDROID_PACKAGE = "com.mealji";
const PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`;
const WEBSITE_URL = "https://mealji.in";

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ESCAPES[char]);

/** Opens the app at `path` (e.g. "dish/<id>"); Android falls back to the Play Store without it. */
export function openAppUrl(path, userAgent = "") {
  if (/android/i.test(userAgent)) {
    return `intent://${path}#Intent;scheme=mealji;package=${ANDROID_PACKAGE};S.browser_fallback_url=${encodeURIComponent(PLAY_STORE_URL)};end`;
  }
  return `mealji://${path}`;
}

/**
 * Presses the button once when an Android browser shows the page: the app, or the Play Store without
 * it. Not on iPhone, where a missing app shows an error. Skipped on reload and Back.
 */
const AUTO_OPEN = 'var k="opened:"+location.pathname;try{if(!sessionStorage.getItem(k)){sessionStorage.setItem(k,"1");location.href=document.querySelector(".button").href}}catch(e){}';
export const AUTO_OPEN_CSP = `'sha256-${createHash("sha256").update(AUTO_OPEN).digest("base64")}'`;

/** The page behind a shared link. The og: tags make the preview card in WhatsApp and others. */
export function sharePage({ title, description, imageUrl, pageUrl, appPath, buttonLabel, autoOpen = false, userAgent = "" }) {
  const image = /^https:\/\//.test(imageUrl || "") ? imageUrl : null;
  const isPhone = /android|iphone|ipad|ipod/i.test(userAgent);
  const isApple = /iphone|ipad|ipod/i.test(userAgent);
  const primary = isPhone
    ? { href: openAppUrl(appPath, userAgent), label: buttonLabel }
    : { href: PLAY_STORE_URL, label: "Get the app on Google Play" };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} | Meal Ji</title>
<meta name="description" content="${escapeHtml(description)}">
<meta property="og:site_name" content="Meal Ji">
<meta property="og:type" content="website">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(pageUrl)}">
${image ? `<meta property="og:image" content="${escapeHtml(image)}">\n<meta name="twitter:card" content="summary_large_image">` : ""}
<style>
*{box-sizing:border-box}body{margin:0;background:#fff;color:#111114;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:480px;margin:0 auto;padding-bottom:40px}img{display:block;width:100%;aspect-ratio:4/3;object-fit:cover}
.body{padding:28px 20px}.brand{margin:0 0 10px;color:#C2410C;font-weight:700}h1{margin:0 0 10px;font-size:28px;line-height:1.2;overflow-wrap:anywhere}
.text{margin:0 0 28px;color:#55555F;font-size:16px;line-height:1.5}
.button{display:block;padding:16px;border-radius:16px;background:#C2410C;color:#fff;font-weight:700;text-align:center;text-decoration:none}
.more{display:block;margin-top:18px;color:#C2410C;text-align:center}
</style>
</head>
<body><main>
${image ? `<img src="${escapeHtml(image)}" alt="">` : ""}
<div class="body">
<p class="brand">Meal Ji</p>
<h1>${escapeHtml(title)}</h1>
<p class="text">${escapeHtml(description)}</p>
<a class="button" href="${escapeHtml(primary.href)}">${escapeHtml(primary.label)}</a>
${isPhone && !isApple ? `<a class="more" href="${escapeHtml(PLAY_STORE_URL)}">Don't have the app? Get it on Google Play</a>` : `<a class="more" href="${WEBSITE_URL}">Visit mealji.in</a>`}
</div></main>${autoOpen && /android/i.test(userAgent) ? `<script>${AUTO_OPEN}</script>` : ""}</body>
</html>`;
}
