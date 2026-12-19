// Service worker.
// 1. Opens the teacher panel in a normal tab (popups close when they lose focus).
// 2. Forwards global keyboard shortcuts (chrome.commands, "global": true, so
//    they work while Zoom has focus) to the panel.
// 3. Sends captions to Zoom. The POST runs here, with host permission for
//    *.zoom.us, so it isn't subject to CORS. lib/zoom.js only allows
//    caption hosts (wmcc.zoom.us or regional ones like us04wmcc.zoom.us).
//
// Message from the panel: { type: "zoom.send", tokenUrl, text }
// Reply: { ok, status, seq, code?, message? }  (see lib/zoom.js)

import { SeqCounter, sendCaption } from "./lib/zoom.js";

const PANEL_URL = chrome.runtime.getURL("panel.html");
const counter = new SeqCounter(chrome.storage.local);

// Send one caption at a time, in the order the panel asked.
let sending = Promise.resolve();

chrome.action.onClicked.addListener(async () => {
  const [existing] = await chrome.runtime.getContexts({
    contextTypes: ["TAB"],
    documentUrls: [PANEL_URL],
  });
  if (existing) {
    await chrome.tabs.update(existing.tabId, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: PANEL_URL });
  }
});

chrome.commands.onCommand.addListener((command) => {
  // No panel open means nobody to act on it; ignore.
  chrome.runtime.sendMessage({ type: "command", command }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.type !== "zoom.send") return false;
  const job = sending.then(() => sendCaption({ tokenUrl: message.tokenUrl, text: message.text, counter }));
  sending = job.catch(() => {});
  job.then(sendResponse, (err) =>
    sendResponse({ ok: false, status: 0, seq: 0, code: "internal", message: String(err?.message ?? err) }),
  );
  return true; // reply asynchronously
});
