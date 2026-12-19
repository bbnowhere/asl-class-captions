// Teacher panel. Step 3: camera preview -> Sign-Speak -> live and finished text.

import { SignSpeakClient } from "./lib/signspeak.js";
import { loadSettings, saveSettings } from "./lib/settings.js";

const $ = (id) => document.getElementById(id);

let settings;
let cameraStream = null;
let client = null;
let connectedAt = null;
let inputSeconds = 0;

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
  client.on("partial", ({ text }) => {
    $("partial").textContent = text;
  });
  client.on("final", addFinal);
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

function addFinal({ text, confidence }) {
  $("partial").textContent = "";
  const li = document.createElement("li");
  li.textContent = text;
  if (typeof confidence === "number") {
    const score = document.createElement("span");
    score.className = "score";
    score.textContent = `score ${confidence.toFixed(2)}`;
    li.append(score);
  }
  $("finals").append(li);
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
