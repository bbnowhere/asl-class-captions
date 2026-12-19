// End-to-end check of the teacher panel in real Chrome, with no credits used:
// Sign-Speak (backend, SDP exchange, RTCPeerConnection) is faked inside the
// page and the Zoom POST is intercepted at the browser.
//
// Usage: node scripts/e2e-panel.mjs        (needs google-chrome on PATH; CHROME=... to override)
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const extDir = fileURLToPath(new URL("../extension", import.meta.url));
const profile = mkdtempSync(join(tmpdir(), "asl-captions-e2e-"));
const chrome = spawn(process.env.CHROME ?? "google-chrome", [
  "--headless=new", "--remote-debugging-port=9334", `--user-data-dir=${profile}`,
  "--enable-unsafe-extension-debugging", "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream", "--no-first-run", "about:blank",
], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let version;
for (let i = 0; i < 50 && !version; i++) {
  try { version = await (await fetch("http://127.0.0.1:9334/json/version")).json(); } catch { await sleep(200); }
}
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0; const pending = new Map(); const events = []; const zoomHits = [];
const send = (method, params = {}, sessionId) => new Promise((r) => {
  const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params, sessionId }));
});
let zoomStatus = 200;
ws.addEventListener("message", (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  if (msg.method === "Fetch.requestPaused") {
    const { requestId, request } = msg.params;
    zoomHits.push({ url: request.url, body: request.postData, type: request.headers["Content-Type"] });
    send("Fetch.fulfillRequest", { requestId, responseCode: zoomStatus, body: "" }, msg.sessionId);
    return;
  }
  events.push(msg);
});

const extId = (await send("Extensions.loadUnpacked", { path: extDir })).result.id;
const PANEL = `chrome-extension://${extId}/panel.html`;

// Intercept Zoom requests from the service worker.
const sw = (await send("Target.getTargets")).result.targetInfos.find((t) => t.type === "service_worker" && t.url.includes(extId));
const { result: { sessionId: swSession } } = await send("Target.attachToTarget", { targetId: sw.targetId, flatten: true });
await send("Fetch.enable", { patterns: [{ urlPattern: "https://wmcc.zoom.us/*" }] }, swSession);

const FAKES = `
(() => {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, init = {}) => {
    url = String(url);
    if (url.endsWith("/client-secret")) return Response.json({ client_secret: { value: "s8k_cs_fake", expires_at: 0 }, ice_servers: [] }, { status: 201 });
    if (url === "https://api.sign-speak.com/v1/realtime/calls") return new Response("v=0 answer", { status: 201, headers: { Location: "/v1/realtime/calls/call_fake" } });
    if (url.startsWith("https://api.sign-speak.com/")) return new Response(null, { status: 204 });
    return realFetch(url, init);
  };
  class FakeDC { readyState = "open"; sent = []; send(s) { this.sent.push(JSON.parse(s)); } close() {} }
  window.RTCPeerConnection = class {
    iceGatheringState = "complete"; connectionState = "new";
    constructor() { window.__pc = this; }
    createDataChannel() { return (window.__dc = new FakeDC()); }
    addTransceiver() {} addTrack() {}
    async createOffer() { return { type: "offer", sdp: "v=0 offer" }; }
    async setLocalDescription(d) { this.localDescription = d; }
    async setRemoteDescription() {}
    addEventListener() {} removeEventListener() {} close() {}
  };
  window.__deliver = (e) => window.__dc.onmessage({ data: JSON.stringify(e) });
})();`;

const { result: { targetId } } = await send("Target.createTarget", { url: "about:blank" });
const { result: { sessionId } } = await send("Target.attachToTarget", { targetId, flatten: true });
await send("Page.enable", {}, sessionId);
await send("Runtime.enable", {}, sessionId);
await send("Page.addScriptToEvaluateOnNewDocument", { source: FAKES }, sessionId);
await send("Page.navigate", { url: PANEL }, sessionId);
await sleep(1500);
const js = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
  if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result.result.value;
};
const key = async (k) => {
  const code = { Enter: 13, Escape: 27 }[k];
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: code }, sessionId);
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: code }, sessionId);
  await sleep(300);
};
const queueTexts = () => js(`[...document.querySelectorAll("#queue .item-text")].map(b => b.textContent)`);
let failures = 0;
const check = (label, cond, detail = "") => {
  if (!cond) failures++;
  console.log(`${cond ? "PASS" : "FAIL"} ${label}${cond || !detail ? "" : ` — ${detail}`}`);
};

await js(`chrome.storage.local.set({ appToken: "test", zoomTokenUrl: "https://wmcc.zoom.us/closedcaption?id=FAKE&signature=a%2Fb" })`);
await send("Page.reload", {}, sessionId);
await sleep(1500);

await js(`document.getElementById("connect").click()`);
await sleep(500);
await js(`__deliver({ type: "session.created" }); __deliver({ type: "session.admitted", session: {} })`);
check("status Connected", (await js(`document.getElementById("status").textContent`)) === "Connected");

await js(`document.getElementById("start").click()`);
check("Start sends slr.start", (await js(`__dc.sent.map(e => e.type).join()`)) === "slr.start");
await js(`__deliver({ type: "slr.started" })`);
check("recognition indicator on", (await js(`document.getElementById("recognizing").textContent`)).includes("running"));

await js(`__deliver({ type: "slr.transcript.delta", item_id: "i1", text: "Hello! My name", segments: [] })`);
check("partial shown", (await js(`document.getElementById("partial").textContent`)) === "Hello! My name");

await js(`__deliver({ type: "slr.transcript.done", item_id: "i1", confidence: 0.81, text: "x", segments: [
  { id: "s1", start: 0, end: 1, text: "Hello!" },
  { id: "s2", start: 1, end: 3, text: "My name is Alek." },
  { id: "s3", start: 3, end: 4, text: "A, B." },
  { id: "s4", start: 4, end: 6, text: "I teach ASL." } ] })`);
check("4 sentences queued", JSON.stringify(await queueTexts()) === JSON.stringify(["Hello!", "My name is Alek.", "A, B.", "I teach ASL."]), JSON.stringify(await queueTexts()));

// Mouse-click Stop leaves focus on the button; shortcuts must still work.
const box = await js(`(() => { const r = document.getElementById("stop").getBoundingClientRect(); return { x: r.x + 5, y: r.y + 5 }; })()`);
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 }, sessionId);
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 }, sessionId);
await sleep(200);
check("focus released after mouse click", (await js(`document.activeElement === document.body`)));

await key("Enter");
check("Enter sent top to Zoom", zoomHits.length === 1 && zoomHits[0].body === "Hello!", JSON.stringify(zoomHits[0]));
check("seq=1, lang, token untouched", zoomHits[0]?.url === "https://wmcc.zoom.us/closedcaption?id=FAKE&signature=a%2Fb&seq=1&lang=en-US", zoomHits[0]?.url);
check("text/plain", zoomHits[0]?.type === "text/plain");
check("sent list has it", (await js(`document.getElementById("sent").textContent`)).includes("Hello!"));

// Edit the new top item: click its text, replace, Enter saves.
await js(`document.querySelector("#queue .item-text").click()`);
await sleep(100);
await js(`(() => { const t = document.querySelector("#queue textarea"); t.value = "My name is Alok."; })()`);
await key("Enter");
check("edit saved, not sent", JSON.stringify((await queueTexts()).slice(0, 1)) === '["My name is Alok."]' && zoomHits.length === 1);
await key("Enter");
check("edited text sent with seq=2", zoomHits[1]?.body === "My name is Alok." && zoomHits[1]?.url.includes("seq=2&"), zoomHits[1]?.url);

await key("Escape");
check("Esc discarded 'A, B.'", JSON.stringify(await queueTexts()) === '["I teach ASL."]', JSON.stringify(await queueTexts()));

// Shortcuts must not fire while typing.
await js(`document.getElementById("zoomTokenUrl").focus()`);
await key("Enter");
check("Enter in a text field doesn't send", zoomHits.length === 2);
await js(`document.activeElement.blur()`);

// 403: item stays, tip shown, no retry.
zoomStatus = 403;
await key("Enter");
check("403 not retried", zoomHits.length === 3);
check("403 keeps item", JSON.stringify(await queueTexts()) === '["I teach ASL."]');
check("403 tip shown", (await js(`document.getElementById("error").textContent`)).includes("automatic captions"));

// Reload: seq keeps counting for this token.
zoomStatus = 200;
await js(`chrome.runtime.sendMessage({ type: "zoom.send", tokenUrl: "https://wmcc.zoom.us/closedcaption?id=FAKE&signature=a%2Fb", text: "after reload" })`);
check("seq continues (4)", zoomHits[3]?.url.includes("seq=4&"), zoomHits[3]?.url);

await js(`document.getElementById("disconnect").click()`);
await sleep(300);
check("disconnected", (await js(`document.getElementById("status").textContent`)) === "Disconnected");

const problems = events.filter((e) => e.method === "Runtime.exceptionThrown" ||
  (e.method === "Runtime.consoleAPICalled" && e.params.type === "error"));
check("no console errors", problems.length === 0, JSON.stringify(problems.map((p) => p.params)).slice(0, 500));
ws.close();
chrome.kill();
await sleep(500);
rmSync(profile, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
