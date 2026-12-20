// Panel settings, persisted in chrome.storage.local.

export const DEFAULT_SETTINGS = Object.freeze({
  backendUrl: "https://asl-class-captions.chromeasl.workers.dev",
  appToken: "",
  zoomTokenUrl: "",
  // Shown in front of each caption ("Alok: Hello!"), because Zoom labels
  // third-party captions with a generic captioner name. Empty = no name.
  captionName: "",
  cameraId: "",
  mode: "review", // review | delayed | live
  idleTimeoutMinutes: 3,
  // Sign activity detection is billed per connected minute, so it is opt-in.
  signActivityDetection: false,
  autotrigger: false,
  // Continuous recognition (Sign-Speak preview): sentences finish while you keep signing.
  continuous: false,
  // How to fill the audio section Sign-Speak requires before video.
  audioMode: "transceiver", // transceiver | recvonly | mic
});

export async function loadSettings(storage = chrome.storage.local) {
  const stored = await storage.get(Object.keys(DEFAULT_SETTINGS));
  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function saveSettings(partial, storage = chrome.storage.local) {
  const known = Object.fromEntries(Object.entries(partial).filter(([k]) => k in DEFAULT_SETTINGS));
  await storage.set(known);
}
