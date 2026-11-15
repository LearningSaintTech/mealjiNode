import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

// A local stand-in for graph.facebook.com: records requests, answers like Meta.
const seen = [];
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => { raw += chunk; });
  req.on("end", () => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null });
    res.setHeader("content-type", "application/json");
    if (req.url.includes("/message_templates") && !req.url.includes("after=")) {
      return res.end(JSON.stringify({ data: [{ id: "1", name: "a", language: "en", status: "APPROVED", category: "MARKETING", components: [] }], paging: { next: `http://127.0.0.1:${server.address().port}/v20.0/WABA1/message_templates?after=x` } }));
    }
    if (req.url.includes("/message_templates")) return res.end(JSON.stringify({ data: [{ id: "2", name: "b", language: "hi", status: "PENDING", category: "UTILITY", components: [] }] }));
    if (raw.includes("\"to\":\"910000000000\"")) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: { code: 131026, message: "Message undeliverable" } }));
    }
    return res.end(JSON.stringify({ messages: [{ id: "wamid.TEST" }] }));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
process.env.WHATSAPP_API_BASE = `http://127.0.0.1:${server.address().port}`;
process.env.WHATSAPP_TOKEN = "test-token";
process.env.WHATSAPP_PHONE_NUMBER_ID = "PN1";
process.env.WHATSAPP_WABA_ID = "WABA1";
const channels = await import("../src/modules/notification/channels.js");
const { parseTemplate, previewBody, templateParams } = await import("../src/modules/whatsapp/whatsapp.service.js");
test.after(() => server.close());

test("templateParams: positional in number order, named in order of use", () => {
  assert.deepEqual(templateParams("Hi {{2}} and {{1}}, {{1}} again"), ["1", "2"]);
  assert.deepEqual(templateParams("Hi {{first_name}}, code {{code}}"), ["first_name", "code"]);
  assert.deepEqual(templateParams("No params"), []);
});

test("parseTemplate: header, body params, buttons that need a value", () => {
  const parsed = parseTemplate({
    id: "99",
    name: "weekend_offer",
    language: "en",
    status: "APPROVED",
    category: "MARKETING",
    rejected_reason: "NONE",
    components: [
      { type: "HEADER", format: "IMAGE", example: { header_handle: ["https://x/h.jpg"] } },
      { type: "BODY", text: "Hi {{1}}, get {{2}} off", example: { body_text: [["Priya", "20%"]] } },
      { type: "FOOTER", text: "Reply STOP to opt out" },
      { type: "BUTTONS", buttons: [{ type: "URL", text: "Order", url: "https://mealji.in/o/{{1}}" }, { type: "QUICK_REPLY", text: "Stop" }, { type: "COPY_CODE", example: "SAVE20" }] },
    ],
  });
  assert.equal(parsed.header.format, "IMAGE");
  assert.deepEqual(parsed.bodyParams, ["1", "2"]);
  assert.deepEqual(parsed.bodyExamples, ["Priya", "20%"]);
  assert.equal(parsed.rejectedReason, null);
  assert.deepEqual(parsed.buttons.map((button) => [button.subType, button.needsValue]), [["url", true], ["quick_reply", false], ["copy_code", true]]);
  assert.equal(previewBody(parsed.bodyText, parsed.bodyParams, ["Priya", "20%"]), "Hi Priya, get 20% off");
});

test("sendWhatsapp: country code, header media, body values and button parameters", async () => {
  seen.length = 0;
  const result = await channels.sendWhatsapp({
    phone: "9876543210",
    templateName: "weekend_offer",
    language: "en",
    variables: ["Priya", "20%"],
    header: { format: "IMAGE", link: "https://cdn.mealji.in/w.jpg" },
    buttons: [{ index: 0, subType: "url", value: "MJ1" }, { index: 2, subType: "copy_code", value: "SAVE20" }],
  });
  assert.deepEqual(result, { ok: true, providerMessageId: "wamid.TEST" });
  const call = seen[0];
  assert.equal(call.url, "/v20.0/PN1/messages");
  assert.equal(call.auth, "Bearer test-token");
  assert.equal(call.body.to, "919876543210");
  const [header, body, url, code] = call.body.template.components;
  assert.deepEqual(header, { type: "header", parameters: [{ type: "image", image: { link: "https://cdn.mealji.in/w.jpg" } }] });
  assert.deepEqual(body.parameters.map((item) => item.text), ["Priya", "20%"]);
  assert.deepEqual(url, { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "MJ1" }] });
  assert.deepEqual(code, { type: "button", sub_type: "copy_code", index: "2", parameters: [{ type: "coupon_code", coupon_code: "SAVE20" }] });
});

test("sendWhatsapp: named parameters carry their names", async () => {
  seen.length = 0;
  await channels.sendWhatsapp({ phone: "9876543210", templateName: "t", variables: ["Priya"], variableNames: ["first_name"] });
  assert.deepEqual(seen[0].body.template.components[0].parameters[0], { type: "text", parameter_name: "first_name", text: "Priya" });
});

test("sendWhatsapp: Meta's not-on-WhatsApp error is permanent", async () => {
  const result = await channels.sendWhatsapp({ phone: "0000000000", templateName: "t" });
  assert.equal(result.ok, false);
  assert.equal(result.permanent, true);
  assert.match(result.error, /131026/);
});

test("sendWhatsappText and sendWhatsappMedia: session messages", async () => {
  seen.length = 0;
  await channels.sendWhatsappText({ phone: "9876543210", text: "Your refund is done" });
  await channels.sendWhatsappMedia({ phone: "919876543210", type: "document", link: "https://cdn.mealji.in/i.pdf", caption: "Invoice", filename: "invoice.pdf" });
  assert.deepEqual(seen[0].body.text, { body: "Your refund is done", preview_url: true });
  assert.equal(seen[1].body.to, "919876543210");
  assert.deepEqual(seen[1].body.document, { link: "https://cdn.mealji.in/i.pdf", caption: "Invoice", filename: "invoice.pdf" });
});

test("fetchWhatsappTemplates: follows Meta's pages", async () => {
  const items = await channels.fetchWhatsappTemplates();
  assert.deepEqual(items.map((item) => item.name), ["a", "b"]);
});
