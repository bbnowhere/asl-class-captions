// End-to-end check of the teacher panel in real Chrome, with no credits used:
// Sign-Speak (backend, SDP exchange, RTCPeerConnection) is faked inside the
// page and the Zoom POST is intercepted at the browser.
//
// Usage: node scripts/e2e-panel.mjs        (needs google-chrome on PATH; CHROME=... to override)
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const extDir = fileURLToPath(new URL("../extension", import.meta.url));
const profile = mkdtempSync(join(tmpdir(), "asl-captions-e2e-"));
// Port 0: Chrome picks a free port and writes it to DevToolsActivePort.
// detached: Chrome runs in its own process group, so it can all be stopped.
const chrome = spawn(process.env.CHROME ?? "google-chrome", [
  "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  "--enable-unsafe-extension-debugging", "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream", "--no-first-run", "about:blank",
], { stdio: "ignore", detached: true });
const stopChrome = () => {
  try { process.kill(-chrome.pid, "SIGKILL"); } catch { /* already gone */ }
};
process.on("exit", stopChrome);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let version;
for (let i = 0; i < 100 && !version; i++) {
  try {
    const port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0];
    version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  } catch {
    await sleep(100);
  }
}
if (!version) throw new Error("Chrome did not start");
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
let sw;
for (let i = 0; i < 50 && !sw; i++) {
  sw = (await send("Target.getTargets")).result.targetInfos.find((t) => t.type === "service_worker" && t.url.includes(extId));
  if (!sw) await sleep(100);
}
if (!sw) throw new Error("extension service worker did not start");
const { result: { sessionId: swSession } } = await send("Target.attachToTarget", { targetId: sw.targetId, flatten: true });
await send("Fetch.enable", { patterns: [{ urlPattern: "https://wmcc.zoom.us/*" }] }, swSession);

const FAKES = `
(() => {
  const realNow = Date.now;
  let offset = 0;
  Date.now = () => realNow.call(Date) + offset;
  window.__advance = (ms) => { offset += ms; };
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
  const code = { Enter: 13, Escape: 27, " ": 32 }[k];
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

check("main button says Connect", (await js(`document.getElementById("main-action").textContent`)) === "Connect");
await js(`document.getElementById("main-action").click()`);
await sleep(500);
await js(`__deliver({ type: "session.created" }); __deliver({ type: "session.admitted", session: {} })`);
check("status Connected", (await js(`document.getElementById("status").textContent`)) === "Connected");

check("main button offers Start signing", (await js(`document.getElementById("main-action").textContent`)) === "Start signing (Space)");
check("next step says press Space", (await js(`document.getElementById("next-step").textContent`)).includes("Press Space"));
await js(`document.getElementById("main-action").click()`);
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
check("main button offers Finish sentence", (await js(`document.getElementById("main-action").textContent`)) === "Finish sentence (Space)");
check("next step while signing", (await js(`document.getElementById("next-step").textContent`)).startsWith("Signing"));
await sleep(450); // past the double-tap guard
const box = await js(`(() => { const r = document.getElementById("main-action").getBoundingClientRect(); return { x: r.x + 5, y: r.y + 5 }; })()`);
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 }, sessionId);
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 }, sessionId);
await sleep(200);
check("focus released after mouse click", (await js(`document.activeElement === document.body`)));

await js(`__deliver({ type: "slr.stopped" })`);
check("next step names the top sentence", (await js(`document.getElementById("next-step").textContent`)).includes("“Hello!”"));
await key("Enter");
check("Enter sent top to Zoom", zoomHits.length === 1 && zoomHits[0].body === "Hello!", JSON.stringify(zoomHits[0]));
check("seq=1, lang, token untouched", zoomHits[0]?.url === "https://wmcc.zoom.us/closedcaption?id=FAKE&signature=a%2Fb&seq=1&lang=en-US", zoomHits[0]?.url);
check("text/plain", zoomHits[0]?.type === "text/plain");
check("sent list has it", (await js(`document.getElementById("sent").textContent`)).includes("Hello!"));
check("overlay shows what students see", (await js(`!document.getElementById("caption-overlay").hidden && document.getElementById("caption-overlay").textContent.includes("Students see") && document.getElementById("caption-overlay-text").textContent === "Hello!"`)));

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
await js(`document.getElementById("zoom-edit").open = true; document.getElementById("zoomTokenUrl").focus()`);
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

// Space toggles recognition.
await js(`__deliver({ type: "slr.stopped" }); document.activeElement.blur(); __dc.sent.length = 0`);
await key(" ");
check("Space sends slr.start", (await js(`__dc.sent.map(e => e.type).join()`)) === "slr.start");
await js(`__deliver({ type: "slr.started" })`);
await sleep(1100);
check("running timer in pill", /Recognition running 0:0\d/.test(await js(`document.getElementById("recognizing").textContent`)));
check("tab title shows recognizing", (await js(`document.title`)).startsWith("● Recognizing"));
await sleep(400);
await key(" ");
check("Space again sends slr.stop", (await js(`__dc.sent.map(e => e.type).join()`)) === "slr.start,slr.stop");
await js(`__deliver({ type: "slr.stopped" })`);
check("indicator off", (await js(`document.getElementById("recognizing").textContent`)) === "Recognition off");

// Idle auto-stop: recognition running, then 4 minutes with no new text.
await sleep(450);
await js(`__dc.sent.length = 0; document.getElementById("main-action").click(); __deliver({ type: "slr.started" }); __advance(4 * 60_000)`);
await sleep(5500);
check("idle auto-stop sends slr.stop", (await js(`__dc.sent.map(e => e.type).join()`)) === "slr.start,slr.stop");
check("idle notice shown", (await js(`document.getElementById("notice").textContent`)).includes("Recognition stopped"));
await js(`__deliver({ type: "slr.stopped" })`);

// Working from Zoom: badge, global shortcuts (as forwarded by the service
// worker), and the floating window.
check("badge shows 1 waiting", (await js(`chrome.action.getBadgeText({})`)) === "1");
check("global shortcuts listed", (await js(`document.getElementById("global-keys").textContent`)).includes("Ctrl+Shift+1"),
  await js(`document.getElementById("global-keys").textContent`));

const gesture = await send("Runtime.evaluate", { expression: `document.getElementById("float").click()`, userGesture: true, awaitPromise: true }, sessionId);
await sleep(800);
const floatOpen = await js(`!!globalThis.documentPictureInPicture?.window`);
check("floating window opens", floatOpen, JSON.stringify(gesture.result?.exceptionDetails ?? "") + (await js(`document.getElementById("error").textContent`)));
if (floatOpen) {
  const f = (id) => js(`documentPictureInPicture.window.document.getElementById("${id}").textContent`);
  check("floating window shows next sentence", (await f("f-next-text")) === "I teach ASL.");
  check("floating window styled", (await js(`documentPictureInPicture.window.document.styleSheets.length`)) > 0);
}

const command = (name) => send("Runtime.evaluate", { expression: `chrome.runtime.sendMessage({ type: "command", command: "${name}" })`, awaitPromise: true }, swSession);
await js(`__dc.sent.length = 0`);
await command("toggle-recognition");
await sleep(300);
check("global toggle starts recognition", (await js(`__dc.sent.map(e => e.type).join()`)) === "slr.start");
await js(`__deliver({ type: "slr.started" }); __deliver({ type: "slr.transcript.delta", item_id: "i9", text: "Good morning", segments: [] })`);
await sleep(1100);
check("badge shows REC", (await js(`chrome.action.getBadgeText({})`)) === "REC");
if (floatOpen) {
  check("floating window shows recognizing + live text",
    (await js(`documentPictureInPicture.window.document.getElementById("f-rec-label").textContent`)) === "● Recognizing" &&
    (await js(`documentPictureInPicture.window.document.getElementById("f-partial").textContent`)) === "Good morning");
}
await command("toggle-recognition");
await sleep(300);
check("global toggle stops recognition", (await js(`__dc.sent.map(e => e.type).join()`)) === "slr.start,slr.stop");
await js(`__deliver({ type: "slr.stopped" })`);

await command("send-top");
await sleep(500);
check("global send posts to Zoom", zoomHits.at(-1)?.body === "I teach ASL.", JSON.stringify(zoomHits.at(-1)));
check("badge cleared", (await js(`chrome.action.getBadgeText({})`)) === "");

// Name on captions: Zoom labels third-party captions generically, so the
// signer's name goes in front of each caption.
await js(`const n = document.getElementById("captionName"); n.value = "  Alok: "; n.dispatchEvent(new Event("input")); n.dispatchEvent(new Event("change"))`);
await sleep(300);
check("name tidied and saved", (await js(`chrome.storage.local.get("captionName").then(r => r.captionName)`)) === "Alok");
check("name example updates", (await js(`document.getElementById("captionName-example").textContent`)) === "“Alok: Hello everyone!”");
await js(`document.getElementById("zoom-test").click()`);
await sleep(500);
check("test caption carries the name", zoomHits.at(-1)?.body === "Alok: This is a test caption.", JSON.stringify(zoomHits.at(-1)));
check("overlay shows the named caption", (await js(`document.getElementById("caption-overlay-text").textContent`)) === "Alok: This is a test caption.");
if (floatOpen) {
  check("floating window: queue empty", (await js(`documentPictureInPicture.window.document.getElementById("f-next-text").textContent`)) === "No sentences waiting");
  await js(`documentPictureInPicture.window.close()`);
}

await js(`__deliver({ type: "usage.update", usage: { input_seconds: 65 } })`);
check("usage shows minutes", (await js(`document.getElementById("usage").textContent`)).startsWith("Recognition used 1:05"));

await js(`document.getElementById("disconnect").click()`);
await sleep(300);
check("disconnected", (await js(`document.getElementById("status").textContent`)) === "Disconnected");

// Transcript survives a reload and exports.
check("transcript has the 3 captions sent from the panel", (await js(`document.querySelectorAll("#sent li").length`)) === 3);
await send("Page.reload", {}, sessionId);
await sleep(1500);
check("transcript kept after reload", (await js(`document.querySelectorAll("#sent li").length`)) === 3);
check("name kept after reload", (await js(`document.getElementById("captionName").value`)) === "Alok");
const dl = join(profile, "downloads");
await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dl });
await js(`document.getElementById("export-srt").click()`);
await js(`document.getElementById("export-txt").click()`);
await sleep(1500);
const files = (() => { try { return readdirSync(dl); } catch { return []; } })();
const srtFile = files.find((f) => f.endsWith(".srt"));
const srt = srtFile ? readFileSync(join(dl, srtFile), "utf8") : "";
check("SRT export", /^1\n00:00:00,000 --> 00:00:0\d,\d{3}\nHello!\n\n2\n/.test(srt), JSON.stringify(srt.slice(0, 120)));
check("TXT export", files.some((f) => f.endsWith(".txt")), files.join());

// Preview mode: no Zoom token, so Enter shows the caption on the preview only.
await js(`document.getElementById("zoom-clear").click()`);
await sleep(300);
check("preview mode explained", (await js(`document.getElementById("zoom-mode").textContent`)).startsWith("Preview only"));
check("send button says Show", (await js(`document.getElementById("send-top").textContent`)) === "Show (Enter)");
await js(`document.getElementById("main-action").click()`);
await sleep(500);
await js(`__deliver({ type: "session.admitted", session: {} }); __deliver({ type: "slr.transcript.done", item_id: "p1", confidence: 0.3, text: "x", segments: [{ id: "p", start: 0, end: 1, text: "Practice with me." }] })`);
check("low score flagged", (await js(`document.querySelector("#queue .meta")?.textContent ?? ""`)).includes("Low recognition score"));
const hitsBefore = zoomHits.length;
await js(`document.activeElement.blur()`);
await key("Enter");
check("preview: nothing sent to Zoom", zoomHits.length === hitsBefore);
check("preview: overlay shows it", (await js(`document.getElementById("caption-overlay-label").textContent + "|" + document.getElementById("caption-overlay-text").textContent`)) === "Preview|Alok: Practice with me.");
check("preview: transcript entry tagged", (await js(`document.querySelector("#sent li:last-child")?.textContent ?? ""`)).includes("Practice with me.preview"));
check("transcript keeps the plain sentence", !(await js(`document.querySelector("#sent li:last-child")?.textContent ?? ""`)).includes("Alok:"));
await js(`document.getElementById("disconnect").click()`);
await sleep(300);

// Accessibility basics.
check("every button has an aria-label", (await js(`[...document.querySelectorAll("button")].every(b => b.getAttribute("aria-label"))`)));
check("live text at least 28px", (await js(`parseFloat(getComputedStyle(document.getElementById("partial")).fontSize)`)) >= 28);
check("form fields are labelled", (await js(`[...document.querySelectorAll("input, select, textarea")].every(el => el.labels?.length || el.getAttribute("aria-label"))`)));

const problems = events.filter((e) => e.method === "Runtime.exceptionThrown" ||
  (e.method === "Runtime.consoleAPICalled" && e.params.type === "error"));
check("no console errors", problems.length === 0, JSON.stringify(problems.map((p) => p.params)).slice(0, 500));
ws.close();
stopChrome();
await sleep(500);
rmSync(profile, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
