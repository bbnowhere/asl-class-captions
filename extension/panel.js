// Teacher panel: camera -> Sign-Speak -> review queue -> Zoom captions.

import { SignSpeakClient } from "./lib/signspeak.js";
import { loadSettings, saveSettings } from "./lib/settings.js";
import { ReviewQueue, SentenceSplitter } from "./lib/review-queue.js";
import { checkTokenUrl } from "./lib/zoom.js";
import { Transcript, exportFileName } from "./lib/transcript.js";
import { FloatWindow } from "./lib/float-window.js";
import { captionText, cleanName } from "./lib/caption-text.js";

const $ = (id) => document.getElementById(id);

let settings;
let cameraStream = null;
let client = null;
let connectedAt = null;
let inputSeconds = 0; // this Sign-Speak session (usage.update is a running total)
let usedBefore = 0; // earlier sessions since the panel opened
let recognizingSince = null;
let lastActivityAt = Date.now(); // new text, signing, or a key press
let lastToggleAt = 0;
let lastPartial = "";

const queue = new ReviewQueue();
const splitter = new SentenceSplitter();
let transcript = new Transcript();
let editingId = null;
let sending = false;

const TITLE = document.title;

const floatWindow = new FloatWindow({
  onAction: runAction,
  onKeydown: onShortcut,
  onClose: () => ($("float").textContent = "Float over Zoom"),
});
let lastBadge = null;

// Global shortcuts (manifest "commands") arrive from the service worker.
const COMMAND_ACTIONS = { "toggle-recognition": "toggle", "send-top": "send", "discard-top": "discard" };
const COMMAND_LABELS = {
  "toggle-recognition": "Start signing / finish the sentence",
  "send-top": "Send the next sentence",
  "discard-top": "Discard the next sentence",
};

// Below this score a queued sentence is flagged for a second look. Sign-Speak's
// confidence is a relative score, not a probability, so this is a heuristic.
const LOW_SCORE = 0.5;
let overlayTimer = null;

const STATUS_TEXT = {
  idle: ["Not connected", ""],
  minting: ["Getting a session…", "warn"],
  connecting: ["Connecting…", "warn"],
  created: ["Connected, waiting to be admitted…", "warn"],
  waiting: ["In the queue", "warn"],
  admitted: ["Connected", "ok"],
  reconnecting: ["Reconnecting…", "warn"],
  ended: ["Disconnected", ""],
};

// Plain-language messages for the errors a teacher can act on.
const ERROR_TEXT = {
  invalid_app_token: "The app token is wrong. Check it in Settings.",
  backend_unreachable: "Can't reach the backend. Check your internet connection and the backend URL in Settings.",
  insufficient_credits: "Sign-Speak credits are used up (402).",
  account_suspended: "The Sign-Speak account is suspended (402).",
  beta_required: "Sign activity detection isn't enabled for this key. Turn it off in Settings.",
  quota_exceeded: "The Sign-Speak usage quota is reached (429).",
  rate_limited: "Too many requests to Sign-Speak. Wait a moment and try again.",
  too_many_waiting: "Too many sessions are waiting. Try again in a minute.",
  realtime_disabled: "Real-time recognition is disabled for this Sign-Speak key.",
  waiting_timeout: "Waited 10 minutes in Sign-Speak's queue without being admitted.",
  session_expired: "The Sign-Speak session expired.",
  connection_failed: "The video connection to Sign-Speak failed.",
  no_camera: "No camera is available.",
};

init();

async function init() {
  settings = await loadSettings();
  fillSettingsForm();
  if (!settings.appToken) {
    $("settings").open = true;
    $("appToken").focus();
  }
  renderZoomMode();

  await startCamera(settings.cameraId);
  await listCameras();
  navigator.mediaDevices.addEventListener("devicechange", listCameras);

  $("camera").addEventListener("change", onCameraChange);
  $("main-action").addEventListener("click", onMainAction);
  $("disconnect").addEventListener("click", () => client?.disconnect());
  $("zoom-clear").addEventListener("click", usePreviewOnly);
  $("export-txt").addEventListener("click", () => exportTranscript("txt"));
  $("export-srt").addEventListener("click", () => exportTranscript("srt"));
  $("clear-transcript").addEventListener("click", clearTranscript);
  $("float").addEventListener("click", toggleFloat);
  $("float").disabled = !FloatWindow.supported;
  $("shortcuts").addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "command" && COMMAND_ACTIONS[message.command]) runAction(COMMAND_ACTIONS[message.command]);
  });
  renderGlobalShortcuts();
  // Re-read shortcuts when coming back from chrome://extensions/shortcuts.
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && renderGlobalShortcuts());
  $("settings-form").addEventListener("submit", onSaveSettings);
  $("captionName").addEventListener("input", renderNameExample);
  $("captionName").addEventListener("change", onSaveCaptionName);
  $("zoom-form").addEventListener("submit", onSaveZoomToken);
  $("zoom-test").addEventListener("click", sendTestCaption);
  $("send-top").addEventListener("click", sendTop);
  $("discard-top").addEventListener("click", discardTop);
  document.addEventListener("keydown", onShortcut);
  // A mouse click leaves focus on the button, which would swallow Enter/Esc.
  // Drop it after mouse clicks only (keyboard activation has detail 0).
  document.addEventListener("click", (e) => {
    if (e.detail > 0) e.target.closest?.("button, summary")?.blur();
  });
  renderQueue();

  const stored = await chrome.storage.local.get("transcript");
  transcript = new Transcript(stored.transcript ?? []);
  renderTranscript();

  // Hang up if the tab closes, so the session doesn't keep running.
  window.addEventListener("pagehide", () => {
    client?.disconnect();
    chrome.action.setBadgeText({ text: "" });
  });
  setInterval(renderUsage, 1000);
  setInterval(checkIdle, 5000);
  renderStatus({ state: "idle" });
}

// --- camera -------------------------------------------------------------------

async function startCamera(deviceId) {
  cameraStream?.getTracks().forEach((t) => t.stop());
  const video = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
  if (deviceId) video.deviceId = { exact: deviceId };
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
  } catch (err) {
    if (deviceId && ["OverconstrainedError", "NotFoundError"].includes(err.name)) {
      return startCamera(""); // saved camera is gone; use the default
    }
    cameraStream = null;
    showError(`Can't open the camera: ${err.message || err.name}. Allow camera access for this page and reload.`);
    return;
  }
  $("preview").srcObject = cameraStream;
}

async function listCameras() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const cameras = devices.filter((d) => d.kind === "videoinput");
  const current = cameraStream?.getVideoTracks()[0]?.getSettings().deviceId;
  const select = $("camera");
  select.replaceChildren(
    ...cameras.map((d, i) => new Option(d.label || `Camera ${i + 1}`, d.deviceId, false, d.deviceId === current)),
  );
}

async function onCameraChange() {
  const cameraId = $("camera").value;
  await saveSettings({ cameraId });
  settings.cameraId = cameraId;
  await startCamera(cameraId);
}

// --- Sign-Speak ---------------------------------------------------------------

async function connect() {
  hideError();
  if (!settings.appToken) {
    showError("Enter the app token in Settings first.");
    $("settings").open = true;
    $("appToken").focus();
    return;
  }
  if (!cameraStream) {
    showError("No camera. Allow camera access and reload the page.");
    return;
  }

  const sessionOptions = { fps: 15 };
  if (settings.continuous) sessionOptions.continuous = true;
  if (settings.signActivityDetection) {
    sessionOptions.sign_activity_detection = true;
    sessionOptions.autotrigger = settings.autotrigger;
  }
  client = new SignSpeakClient({
    backendUrl: settings.backendUrl,
    appToken: settings.appToken,
    sessionOptions,
    audioMode: settings.audioMode,
  });

  client.on("status", renderStatus);
  client.on("recognizing", renderRecognizing);
  client.on("partial", (partial) => {
    if (partial.text !== lastPartial) lastActivityAt = Date.now();
    lastPartial = partial.text;
    $("partial").textContent = partial.text;
    enqueue(splitter.fromDelta(partial));
    renderFloat();
  });
  client.on("final", (final) => {
    $("partial").textContent = "";
    enqueue(splitter.fromDone(final));
  });
  client.on("activity", ({ state }) => {
    const el = $("activity");
    el.hidden = false;
    el.dataset.state = state;
    el.textContent = state === "signing" ? "Signing" : "Idle";
    if (state === "signing") lastActivityAt = Date.now();
  });
  client.on("usage", (u) => {
    inputSeconds = u.inputSeconds;
    renderUsage();
  });
  client.on("error", (err) => {
    showError(describeError(err));
    log("error", err);
  });
  client.on("event", (e) => log("event", e));

  usedBefore += inputSeconds;
  inputSeconds = 0;
  lastActivityAt = Date.now();
  await client.connect(cameraStream);
}

function renderStatus({ state, queuePosition, reason }) {
  const [text, tone] = STATUS_TEXT[state] ?? [state, ""];
  let label = text;
  if (state === "waiting" && queuePosition) label = `In the queue (position ${queuePosition})`;
  if (state === "ended" && reason && reason !== "hung_up") label = `Disconnected (${reason})`;
  const pill = $("status");
  pill.textContent = label;
  pill.dataset.tone = tone;

  const busy = state !== "idle" && state !== "ended";
  connectedAt = state === "admitted" ? (connectedAt ?? Date.now()) : busy ? connectedAt : null;
  $("disconnect").disabled = !busy;
  $("camera").disabled = busy;
  if (!busy) {
    $("activity").hidden = true;
    $("partial").textContent = "";
  }
  renderUsage();
}

/** The big button: Connect, then Start signing / Finish sentence. */
function onMainAction() {
  const state = client?.state ?? "idle";
  if (state === "idle" || state === "ended") connect();
  else if (state === "admitted") toggleRecognition();
}

function renderControls() {
  const state = client?.state ?? "idle";
  let label;
  let aria;
  let kind;
  if (state === "admitted") {
    [label, aria, kind] = recognizingSince
      ? ["Finish sentence (Space)", "Stop recognition and finish the sentence (Space)", "stop"]
      : ["Start signing (Space)", "Start recognition (Space)", "go"];
  } else if (state === "idle" || state === "ended") {
    [label, aria, kind] = ["Connect", "Connect to Sign-Speak", "primary"];
  } else {
    [label, aria, kind] = ["Connecting…", "Connecting to Sign-Speak", "primary"];
  }
  const btn = $("main-action");
  if (btn.textContent !== label) btn.textContent = label;
  btn.setAttribute("aria-label", aria);
  btn.className = `big ${kind}`;
  btn.disabled = label === "Connecting…";
}

/** One line that always says what to do next. */
function renderNextStep() {
  const state = client?.state ?? "idle";
  const top = queue.top();
  let text;
  if (!settings.appToken) text = "Add the app token in Settings to begin.";
  else if (state === "idle" || state === "ended") text = "Press Connect to begin.";
  else if (state !== "admitted") text = "Connecting to Sign-Speak…";
  else if (recognizingSince) text = "Signing… press Space when you finish the sentence.";
  else if (top && editingId === null) {
    text = `Press Enter to ${settings.zoomTokenUrl ? "send" : "show"} “${top.text}”, or Esc to discard it.`;
  } else text = "Press Space, then sign a sentence.";
  if ($("next-step").textContent !== text) $("next-step").textContent = text;
}

function renderRecognizing(on) {
  recognizingSince = on ? Date.now() : null;
  if (on) lastActivityAt = Date.now();
  renderUsage();
}

/** Space: start recognition, or stop it to finish the sentence. */
function toggleRecognition() {
  if (!client || client.state !== "admitted") {
    showNotice("Connect first, then press Space to start recognition.");
    return;
  }
  const now = Date.now();
  if (now - lastToggleAt < 400) return; // ignore a double tap before the server answers
  lastToggleAt = now;
  if (client.recognizing) client.stop();
  else client.start();
}

/**
 * Credits are only used while recognition runs, so stop it after the idle
 * timeout. With sign activity detection on, connected minutes are billed too,
 * so also hang up when idle and not recognizing.
 */
function checkIdle() {
  if (!client) return;
  const minutes = settings.idleTimeoutMinutes;
  if (Date.now() - lastActivityAt < minutes * 60_000) return;
  if (client.recognizing) {
    client.stop();
    lastActivityAt = Date.now();
    showNotice(`Recognition stopped: nothing new was recognized for ${minutes} min. Press Space to start again.`);
  } else if (settings.signActivityDetection && client.state === "admitted") {
    client.disconnect();
    showNotice(`Disconnected after ${minutes} min idle (sign activity detection is billed per connected minute).`);
  }
}

// --- review queue -------------------------------------------------------------

function enqueue(sentences) {
  for (const s of sentences) queue.add(s);
  if (sentences.length) renderQueue();
}

function onShortcut(event) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
  // Never while typing, and never steal Enter from a focused control.
  if (event.target.closest?.("input, textarea, select, button, a[href], summary, [contenteditable]")) return;
  lastActivityAt = Date.now();
  if (event.key === " ") {
    event.preventDefault(); // don't scroll
    if (!event.repeat) toggleRecognition();
  } else if (event.key === "Enter") {
    event.preventDefault();
    sendTop();
  } else if (event.key === "Escape") {
    event.preventDefault();
    discardTop();
  }
}

/**
 * Send the top sentence to Zoom. Without a Zoom token (preview mode) it is
 * shown on the camera preview and added to the transcript, so the whole flow
 * can be tried without a Zoom meeting.
 */
async function sendTop() {
  if (sending || editingId !== null) return;
  if (!queue.size) return;
  const preview = !settings.zoomTokenUrl;
  const item = queue.takeTop();
  sending = true;
  renderQueue(item);
  if (!preview) setZoomStatus("Sending…", "");
  const caption = captionText(item.text, settings.captionName);
  const result = preview ? { ok: true, seq: null } : await sendToZoom(caption);
  sending = false;
  if (result.ok) {
    hideError();
    transcript.add({
      text: item.text,
      original: item.original,
      confidence: item.confidence,
      segmentId: item.segmentId,
      seq: result.seq,
      preview,
    });
    await chrome.storage.local.set({ transcript: transcript.toJSON() });
    renderTranscript();
    showCaption(caption, preview);
    setZoomStatus(preview ? "Shown in preview (not sent to Zoom)." : `Sent caption #${result.seq}.`, "ok");
  } else {
    queue.restoreTop(item);
    setZoomStatus(result.message, "bad");
    showError(result.message);
  }
  renderQueue();
}

function discardTop() {
  if (sending || editingId !== null) return;
  if (queue.takeTop()) renderQueue();
}

async function sendToZoom(text) {
  try {
    const reply = await chrome.runtime.sendMessage({ type: "zoom.send", tokenUrl: settings.zoomTokenUrl, text });
    return reply ?? { ok: false, message: "No reply from the extension's background worker." };
  } catch (err) {
    // Usually the extension was updated on disk but not reloaded, so the old
    // background worker (or none) is running.
    if (/Receiving end does not exist|Extension context invalidated/i.test(err.message)) {
      return {
        ok: false,
        message:
          "The extension's background worker isn't responding. Open chrome://extensions, click reload on ASL Class Captions, then close this tab and reopen the panel.",
      };
    }
    return { ok: false, message: `Couldn't send: ${err.message}` };
  }
}

/** @param {object} [inFlight] the item being sent, shown dimmed on top */
function renderQueue(inFlight = null) {
  const list = $("queue");
  const items = inFlight ? [inFlight, ...queue.items] : queue.items;
  list.replaceChildren(...items.map((item, i) => queueItem(item, i === 0, item === inFlight)));
  $("queue-empty").hidden = items.length > 0;
  $("queue-count").textContent = queue.size ? `(${queue.size})` : "";
  $("send-top").disabled = sending || !queue.size;
  $("discard-top").disabled = sending || !queue.size;
  if (editingId !== null) list.querySelector("textarea")?.focus();
  renderNextStep();
  renderFloat();
  updateBadge();
}

function queueItem(item, isTop, isSending) {
  const li = document.createElement("li");
  li.classList.toggle("top", isTop);
  li.classList.toggle("sending", isSending);
  if (isTop) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = isSending ? "Sending…" : "Next";
    li.append(badge);
  }

  if (item.id === editingId) {
    li.append(...editor(item));
    return li;
  }

  const text = document.createElement("button");
  text.type = "button";
  text.className = "item-text";
  text.textContent = item.text;
  text.setAttribute("aria-label", `Edit: ${item.text}`);
  text.disabled = isSending;
  text.addEventListener("click", () => {
    editingId = item.id;
    renderQueue();
  });
  li.append(text);

  const lowScore = typeof item.confidence === "number" && item.confidence < LOW_SCORE && !item.edited;
  if (lowScore || item.edited) {
    const m = document.createElement("div");
    m.className = lowScore ? "meta warn" : "meta";
    m.textContent = lowScore ? "⚠ Low recognition score: check before sending" : "Edited";
    li.append(m);
  }
  return li;
}

function editor(item) {
  const area = document.createElement("textarea");
  area.value = item.text;
  area.rows = 2;
  area.setAttribute("aria-label", "Edit sentence. Enter saves, Escape cancels.");
  const save = () => {
    queue.edit(item.id, area.value);
    editingId = null;
    renderQueue();
  };
  const cancel = () => {
    editingId = null;
    renderQueue();
  };
  area.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  });

  const buttons = document.createElement("div");
  buttons.className = "buttons";
  const saveBtn = Object.assign(document.createElement("button"), { type: "button", textContent: "Save", className: "primary" });
  saveBtn.setAttribute("aria-label", "Save the edited sentence");
  saveBtn.addEventListener("click", save);
  const cancelBtn = Object.assign(document.createElement("button"), { type: "button", textContent: "Cancel" });
  cancelBtn.setAttribute("aria-label", "Cancel editing");
  cancelBtn.addEventListener("click", cancel);
  buttons.append(saveBtn, cancelBtn);
  return [area, buttons];
}

// --- transcript ---------------------------------------------------------------

function renderTranscript() {
  $("sent").replaceChildren(
    ...transcript.entries.map((e) => {
      const li = document.createElement("li");
      const time = document.createElement("time");
      time.dateTime = e.sentAt;
      time.textContent = new Date(e.sentAt).toLocaleTimeString();
      li.append(time, e.text);
      if (e.preview) {
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = "preview";
        li.append(tag);
      }
      return li;
    }),
  );
  const empty = transcript.size === 0;
  $("sent-count").textContent = empty ? "" : `(${transcript.size})`;
  $("sent-empty").hidden = !empty;
  for (const id of ["export-txt", "export-srt", "clear-transcript"]) $(id).disabled = empty;
}

function exportTranscript(ext) {
  const text = ext === "srt" ? transcript.toSrt() : transcript.toTxt();
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: exportFileName(ext) });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function clearTranscript() {
  if (!confirm(`Clear all ${transcript.size} captions from the transcript? Export it first if you need it.`)) return;
  transcript.clear();
  await chrome.storage.local.set({ transcript: [] });
  renderTranscript();
}

// --- Zoom ---------------------------------------------------------------------

async function onSaveZoomToken(event) {
  event?.preventDefault();
  const zoomTokenUrl = $("zoomTokenUrl").value.trim();
  const problem = checkTokenUrl(zoomTokenUrl);
  if (problem) {
    setZoomStatus(problem, "bad");
    return false;
  }
  await saveSettings({ zoomTokenUrl });
  settings.zoomTokenUrl = zoomTokenUrl;
  setZoomStatus("Token saved. Send a test caption to check it.", "ok");
  renderZoomMode();
  $("zoom-edit").open = false;
  $("zoom-test").focus();
  return true;
}

async function usePreviewOnly() {
  await saveSettings({ zoomTokenUrl: "" });
  settings.zoomTokenUrl = "";
  $("zoomTokenUrl").value = "";
  setZoomStatus("", "");
  renderZoomMode();
}

/** Zoom meeting connected, or preview only (no token). */
function renderZoomMode() {
  const zoom = Boolean(settings.zoomTokenUrl);
  const mode = $("zoom-mode");
  mode.textContent = zoom
    ? "✓ Your Zoom meeting. Sentences you send appear as Zoom captions."
    : "Preview only. Sentences you send appear on your camera preview and in the transcript, not in Zoom.";
  mode.dataset.tone = zoom ? "ok" : "warn";
  $("zoom-actions").hidden = !zoom;
  $("zoom-edit-summary").textContent = zoom ? "Change Zoom token" : "Connect a Zoom meeting";
  if (!zoom) $("zoom-edit").open = true;
  $("send-top").textContent = zoom ? "Send (Enter)" : "Show (Enter)";
  renderNextStep();
}

/** Save the name shown in front of captions (on change: blur or Enter). */
async function onSaveCaptionName() {
  const captionName = cleanName($("captionName").value);
  await saveSettings({ captionName });
  settings.captionName = captionName;
  $("captionName").value = captionName;
  renderNameExample();
  setZoomStatus(captionName ? `Captions will show as “${captionName}: …”.` : "Captions will show without a name.", "ok");
}

/** Live example under the name field: “Alok: Hello everyone!”. */
function renderNameExample() {
  $("captionName-example").textContent = `“${captionText("Hello everyone!", $("captionName").value)}”`;
}

/** Show a caption over the camera preview, the way students see it in Zoom. */
function showCaption(text, preview) {
  $("caption-overlay-label").textContent = preview ? "Preview" : "Students see";
  $("caption-overlay-text").textContent = text;
  $("caption-overlay").hidden = false;
  clearTimeout(overlayTimer);
  overlayTimer = setTimeout(() => ($("caption-overlay").hidden = true), 10_000);
}

async function sendTestCaption() {
  if (!(await onSaveZoomToken())) return;
  setZoomStatus("Sending a test caption…", "");
  const test = captionText("This is a test caption.", settings.captionName);
  const result = await sendToZoom(test);
  setZoomStatus(
    result.ok ? `Test caption sent (#${result.seq}). Check Zoom's captions.` : result.message,
    result.ok ? "ok" : "bad",
  );
  if (result.ok) showCaption(test, false);
}

function setZoomStatus(text, tone) {
  const el = $("zoom-status");
  el.textContent = text;
  el.dataset.tone = tone;
  renderFloat();
}

function renderUsage() {
  const connected = connectedAt ? (Date.now() - connectedAt) / 1000 : 0;
  $("usage").textContent = `Recognition used ${mmss(usedBefore + inputSeconds)} · Connected ${mmss(connected)}`;

  // Only the label is a live region; the per-second timer is not announced.
  const pill = $("recognizing");
  const label = recognizingSince ? "● Recognition running" : "Recognition off";
  if ($("recognizing-label").textContent !== label) $("recognizing-label").textContent = label;
  pill.dataset.tone = recognizingSince ? "live" : "";
  if (recognizingSince) {
    const running = mmss((Date.now() - recognizingSince) / 1000);
    $("recognizing-time").textContent = ` ${running}`;
    document.title = `● Recognizing ${running} · ${TITLE}`;
  } else {
    $("recognizing-time").textContent = "";
    document.title = TITLE;
  }
  renderControls();
  renderNextStep();
  renderFloat();
  updateBadge();
}

// --- working from Zoom: global shortcuts, floating window, toolbar badge ---------

/** One entry point for keys, global shortcuts and floating-window buttons. */
function runAction(action) {
  lastActivityAt = Date.now();
  if (action === "toggle") toggleRecognition();
  else if (action === "send") sendTop();
  else if (action === "discard") discardTop();
}

async function toggleFloat() {
  if (floatWindow.isOpen) {
    floatWindow.close();
    return;
  }
  try {
    await floatWindow.open();
    $("float").textContent = "Close floating window";
    renderFloat();
  } catch (err) {
    showError(`Couldn't open the floating window: ${err.message}`);
  }
}

function renderFloat() {
  if (!floatWindow.isOpen) return;
  const top = queue.top();
  floatWindow.render({
    status: { text: $("status").textContent, tone: $("status").dataset.tone ?? "" },
    connected: client?.state === "admitted",
    runningFor: recognizingSince ? mmss((Date.now() - recognizingSince) / 1000) : null,
    partial: $("partial").textContent,
    next: top?.text ?? null,
    waiting: queue.size,
    sending,
    zoom: { text: $("zoom-status").textContent, tone: $("zoom-status").dataset.tone ?? "" },
  });
}

/** Toolbar badge: REC while recognizing, else the number of sentences waiting. */
function updateBadge() {
  const text = recognizingSince ? "REC" : queue.size ? String(queue.size) : "";
  if (text === lastBadge) return;
  lastBadge = text;
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color: recognizingSince ? "#d93025" : "#ffd400" });
  chrome.action.setBadgeTextColor({ color: recognizingSince ? "#ffffff" : "#000000" });
}

async function renderGlobalShortcuts() {
  const order = Object.keys(COMMAND_LABELS);
  const commands = (await chrome.commands.getAll())
    .filter((c) => COMMAND_LABELS[c.name])
    .sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  $("global-keys").replaceChildren(
    ...commands.flatMap((c) => {
      const dt = document.createElement("dt");
      const kbd = document.createElement("kbd");
      kbd.textContent = c.shortcut || "not set";
      dt.append(kbd);
      const dd = document.createElement("dd");
      dd.textContent = COMMAND_LABELS[c.name];
      return [dt, dd];
    }),
  );
  const allSet = commands.every((c) => c.shortcut);
  $("global-keys-warning").hidden = allSet;
  if (!allSet) $("keys-help").open = true;
}

function mmss(seconds) {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// --- settings -----------------------------------------------------------------

function fillSettingsForm() {
  $("backendUrl").value = settings.backendUrl;
  $("appToken").value = settings.appToken;
  $("signActivityDetection").checked = settings.signActivityDetection;
  $("autotrigger").checked = settings.autotrigger;
  $("audioMode").value = settings.audioMode;
  $("continuous").checked = settings.continuous;
  $("zoomTokenUrl").value = settings.zoomTokenUrl;
  $("captionName").value = settings.captionName;
  renderNameExample();
  $("idleTimeoutMinutes").value = settings.idleTimeoutMinutes;
}

async function onSaveSettings(event) {
  event.preventDefault();
  const sad = $("signActivityDetection").checked;
  const next = {
    backendUrl: $("backendUrl").value.trim(),
    appToken: $("appToken").value.trim(),
    signActivityDetection: sad,
    autotrigger: sad && $("autotrigger").checked,
    audioMode: $("audioMode").value,
    continuous: $("continuous").checked,
    idleTimeoutMinutes: clamp(Math.round(Number($("idleTimeoutMinutes").value)) || 3, 1, 30),
  };
  await saveSettings(next);
  Object.assign(settings, next);
  $("autotrigger").checked = next.autotrigger;
  $("idleTimeoutMinutes").value = next.idleTimeoutMinutes;
  renderNextStep();
  $("settings-saved").textContent = "Saved.";
  setTimeout(() => ($("settings-saved").textContent = ""), 3000);
}

// --- messages -----------------------------------------------------------------

function describeError(err) {
  const known = ERROR_TEXT[err.code];
  if (known) return known;
  const status = err.status ? ` (HTTP ${err.status})` : "";
  return `${err.code ?? "Error"}${status}: ${err.message ?? ""}`;
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function showNotice(text) {
  const el = $("notice");
  el.textContent = text;
  el.hidden = false;
}

function showError(text) {
  const el = $("error");
  el.textContent = text;
  el.hidden = false;
}

function hideError() {
  $("error").hidden = true;
  $("notice").hidden = true;
}

function log(kind, data) {
  const el = $("log");
  const line = `${new Date().toLocaleTimeString()} ${kind} ${JSON.stringify(data)}\n`;
  el.textContent = (el.textContent + line).split("\n").slice(-300).join("\n");
  el.scrollTop = el.scrollHeight;
}
