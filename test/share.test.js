import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import express from "express";
import { env } from "../src/config/env.js";
import { KitchenDish } from "../src/modules/catalog/catalog.model.js";
import { shareRouter } from "../src/modules/share/share.routes.js";
import { AUTO_OPEN_CSP, openAppUrl, sharePage } from "../src/modules/share/share.page.js";

const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 10)";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_3 like Mac OS X)";
const page = { title: "Paneer Bao", description: "Steamed buns", imageUrl: "https://media.mealji.in/a.jpg", pageUrl: "https://api.mealji.in/dish/1", appPath: "dish/1", buttonLabel: "Open" };

test("share link opens the app on each phone", () => {
  assert.equal(openAppUrl("dish/1", IPHONE), "mealji://dish/1");
  const android = openAppUrl("dish/1", ANDROID);
  assert.match(android, /^intent:\/\/dish\/1#Intent;scheme=mealji;package=com\.mealji;/);
  assert.ok(android.includes(encodeURIComponent("https://play.google.com/store/apps/details?id=com.mealji")));
});

test("share page has a preview card and no app link on a computer", () => {
  const html = sharePage({ ...page, userAgent: "Mozilla/5.0 (Macintosh)" });
  assert.match(html, /og:title" content="Paneer Bao"/);
  assert.match(html, /og:image" content="https:\/\/media\.mealji\.in\/a\.jpg"/);
  assert.ok(!html.includes("mealji://"));
});

test("only Android dish pages open the app by themselves", () => {
  const html = (userAgent, autoOpen = true) => sharePage({ ...page, autoOpen, userAgent });
  const script = html(ANDROID).match(/<script>(.*)<\/script>/)[1];
  // The browser runs it only when this hash is in the Content-Security-Policy.
  assert.equal(AUTO_OPEN_CSP, `'sha256-${createHash("sha256").update(script).digest("base64")}'`);
  for (const other of [html(IPHONE), html("WhatsApp/2.25"), html(ANDROID, false)]) assert.ok(!other.includes("<script>"));
});

test("phones can verify that dish links belong to the app", async (t) => {
  const cert = "AA:BB";
  const before = env.androidAppCertSha256;
  const server = express().use("/", shareRouter).listen(0);
  t.after(() => { env.androidAppCertSha256 = before; server.close(); });
  const get = async (name) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/.well-known/${name}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /^application\/json/);
    return res.json();
  };
  const [apple] = (await get("apple-app-site-association")).applinks.details;
  assert.deepEqual(apple, { appIDs: ["C2ZR3G9P35.com.mealji.app"], components: [{ "/": "/dish/*" }] });
  env.androidAppCertSha256 = [];
  assert.deepEqual(await get("assetlinks.json"), []);
  env.androidAppCertSha256 = [cert];
  const [android] = await get("assetlinks.json");
  assert.deepEqual(android.target, { namespace: "android_app", package_name: "com.mealji", sha256_cert_fingerprints: [cert] });
});

test("share page escapes menu text and drops unsafe images", () => {
  const html = sharePage({ ...page, title: `<script>alert("x")</script>`, imageUrl: "javascript:alert(1)", userAgent: IPHONE });
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("javascript:"));
  assert.ok(html.includes("&lt;script&gt;"));
});

test("only dishes live on the menu get a page", async (t) => {
  const liveId = "6adf3ed69bc2163dcc788db7";
  const statuses = KitchenDish.schema.path("approvalStatus").enumValues;
  t.mock.method(KitchenDish, "findOne", (filter) => {
    // The status asked for must be one a dish can really have.
    assert.ok(statuses.includes(filter.approvalStatus));
    const dish = filter._id === liveId && filter.isActive === true && filter.approvalStatus === "live"
      ? { _id: liveId, name: "Paneer Bao", description: "Steamed buns", images: [] }
      : null;
    return { select: () => ({ lean: async () => dish }) };
  });
  const server = express().use("/", shareRouter).listen(0);
  t.after(() => server.close());
  const get = (path) => fetch(`http://127.0.0.1:${server.address().port}${path}`, { headers: { "user-agent": IPHONE } });
  const live = await get(`/dish/${liveId}`);
  assert.equal(live.status, 200);
  assert.ok((await live.text()).includes(`mealji://dish/${liveId}`));
  assert.equal((await get("/dish/6adf3ed69bc2163dcc788db8")).status, 404);
  assert.equal((await get("/dish/not-an-id")).status, 404);
  const invite = await get("/invite/rahub035");
  assert.equal(invite.status, 200);
  assert.ok((await invite.text()).includes("RAHUB035"));
});
