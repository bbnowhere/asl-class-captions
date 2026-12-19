// Teacher panel: camera -> Sign-Speak -> review queue -> Zoom captions.

import { SignSpeakClient } from "./lib/signspeak.js";
import { loadSettings, saveSettings } from "./lib/settings.js";
import { ReviewQueue, SentenceSplitter } from "./lib/review-queue.js";
import { checkTokenUrl } from "./lib/zoom.js";

const $ = (id) => document.getElementById(id);

let settings;
let cameraStream = null;
let client = null;
let connectedAt = null;
let inputSeconds = 0;

const queue = new ReviewQueue();
const splitter = new SentenceSplitter();
const sent = []; // { text, original, confidence, segmentId, seq, sentAt }
let editingId = null;
let sending = false;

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
  if (!settings.appToken) $("settings").open = true;

  await startCamera(settings.cameraId);
  await listCameras();
  navigator.mediaDevices.addEventListener("devicechange", listCameras);

  $("camera").addEventListener("change", onCameraChange);
  $("connect").addEventListener("click", connect);
  $("disconnect").addEventListener("click", () => client?.disconnect());
  $("start").addEventListener("click", () => client?.start());
  $("stop").addEventListener("click", () => client?.stop());
  $("settings-form").addEventListener("submit", onSaveSettings);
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

  // Hang up if the tab closes, so the session doesn't keep running.
  window.addEventListener("pagehide", () => client?.disconnect());
  setInterval(renderUsage, 1000);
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
    $("partial").textContent = partial.text;
    enqueue(splitter.fromDelta(partial));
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

  inputSeconds = 0;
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
  $("connect").disabled = busy;
  $("disconnect").disabled = !busy;
  $("camera").disabled = busy;
  $("start").disabled = state !== "admitted";
  $("stop").disabled = state !== "admitted";
  if (!busy) {
    $("activity").hidden = true;
    $("partial").textContent = "";
  }
  renderUsage();
}

function renderRecognizing(on) {
  const pill = $("recognizing");
  pill.textContent = on ? "● Recognition running" : "Recognition off";
  pill.dataset.tone = on ? "live" : "";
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
  if (event.key === "Enter") {
    event.preventDefault();
    sendTop();
  } else if (event.key === "Escape") {
    event.preventDefault();
    discardTop();
  }
}

async function sendTop() {
  if (sending || editingId !== null) return;
  if (!queue.size) return;
  if (!settings.zoomTokenUrl) {
    showError("Paste the Zoom API token in the Zoom captions section first.");
    $("zoomTokenUrl").focus();
    return;
  }
  const item = queue.takeTop();
  sending = true;
  renderQueue(item);
  setZoomStatus("Sending…", "");
  const result = await sendToZoom(item.text);
  sending = false;
  if (result.ok) {
    hideError();
    sent.push({ text: item.text, original: item.original, confidence: item.confidence, segmentId: item.segmentId, seq: result.seq, sentAt: new Date() });
    renderSent();
    setZoomStatus(`Sent caption #${result.seq}.`, "ok");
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
    return { ok: false, message: `Couldn't send: ${err.message}` };
  }
}

/** @param {object} [inFlight] the item being sent, shown dimmed on top */
function renderQueue(inFlight = null) {
  const list = $("queue");
  const items = inFlight ? [inFlight, ...queue.items] : queue.items;
  list.replaceChildren(...items.map((item, i) => queueItem(item, i === 0, item === inFlight)));
  $("queue-empty").hidden = items.length > 0;
  $("send-top").disabled = sending || !queue.size;
  $("discard-top").disabled = sending || !queue.size;
  if (editingId !== null) list.querySelector("textarea")?.focus();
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

  const meta = [];
  if (typeof item.confidence === "number") meta.push(`score ${item.confidence.toFixed(2)}`);
  if (item.edited) meta.push("edited");
  if (meta.length) {
    const m = document.createElement("div");
    m.className = "meta";
    m.textContent = meta.join(" · ");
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
  const saveBtn = Object.assign(document.createElement("button"), { type: "button", textContent: "Save" });
  saveBtn.setAttribute("aria-label", "Save the edited sentence");
  saveBtn.addEventListener("click", save);
  const cancelBtn = Object.assign(document.createElement("button"), { type: "button", textContent: "Cancel" });
  cancelBtn.setAttribute("aria-label", "Cancel editing");
  cancelBtn.addEventListener("click", cancel);
  buttons.append(saveBtn, cancelBtn);
  return [area, buttons];
}

function renderSent() {
  const last = sent[sent.length - 1];
  const li = document.createElement("li");
  const time = document.createElement("time");
  time.dateTime = last.sentAt.toISOString();
  time.textContent = last.sentAt.toLocaleTimeString();
  li.append(time, last.text);
  $("sent").append(li);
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
  setZoomStatus("Token saved.", "ok");
  return true;
}

async function sendTestCaption() {
  if (!(await onSaveZoomToken())) return;
  setZoomStatus("Sending a test caption…", "");
  const result = await sendToZoom("ASL Class Captions: test caption");
  setZoomStatus(
    result.ok ? `Test caption sent (#${result.seq}). Check Zoom's captions.` : result.message,
    result.ok ? "ok" : "bad",
  );
}

function setZoomStatus(text, tone) {
  const el = $("zoom-status");
  el.textContent = text;
  el.dataset.tone = tone;
}

function renderUsage() {
  const secs = connectedAt ? Math.floor((Date.now() - connectedAt) / 1000) : 0;
  const mmss = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  $("usage").textContent = `Recognized ${inputSeconds.toFixed(1)} s · Connected ${mmss}`;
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
  };
  await saveSettings(next);
  Object.assign(settings, next);
  $("autotrigger").checked = next.autotrigger;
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

function showError(text) {
  const el = $("error");
  el.textContent = text;
  el.hidden = false;
}

function hideError() {
  $("error").hidden = true;
}

function log(kind, data) {
  const el = $("log");
  const line = `${new Date().toLocaleTimeString()} ${kind} ${JSON.stringify(data)}\n`;
  el.textContent = (el.textContent + line).split("\n").slice(-300).join("\n");
  el.scrollTop = el.scrollHeight;
}
