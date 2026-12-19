// Sign-Speak real-time recognition client (WebRTC).
// Docs: https://docs.sign-speak.com/guides/realtime.md
//
//   const client = new SignSpeakClient({ backendUrl, appToken });
//   client.on("partial", ({ text }) => ...);
//   await client.connect(cameraStream);   // mint secret, offer SDP, wait for admission
//   client.start(); client.stop();        // slr.start / slr.stop
//   await client.disconnect();            // DELETE the call, close the peer connection
//
// Events: status, recognizing, partial, final, activity, usage, error, event (raw).

const API = "https://api.sign-speak.com/v1";
const DATA_CHANNEL = "sign-speak-events";

// Ends of a session that a reconnect would not fix.
const NO_RECONNECT = new Set([
  "hung_up",
  "quota_exceeded",
  "waiting_timeout",
  "insufficient_credits",
  "account_suspended",
]);

/** An HTTP error in Sign-Speak's { error: { type, code, message, param }, request_id } shape. */
export class SignSpeakError extends Error {
  constructor({ status = 0, type = "", code = "", message = "", param = null, requestId = null }) {
    super(message || code || `HTTP ${status}`);
    Object.assign(this, { status, type, code, param, requestId });
  }

  static async from(response) {
    let body = null;
    try {
      body = await response.json();
    } catch {
      // not JSON
    }
    const e = body?.error ?? {};
    return new SignSpeakError({
      status: response.status,
      type: e.type,
      code: e.code ?? `http_${response.status}`,
      message: e.message ?? response.statusText,
      param: e.param ?? null,
      requestId: body?.request_id ?? null,
    });
  }
}

export class SignSpeakClient {
  #opts;
  #listeners = new Map();
  #state = "idle";
  #recognizing = false;

  // Per-connection state, reset by #teardown().
  #generation = 0;
  #pc = null;
  #dc = null;
  #secret = null;
  #callUrl = null;
  #micStream = null;
  #lastFatalCode = null;

  #videoStream = null;
  #userHungUp = false;
  #reconnects = 0;

  /**
   * @param {object} opts
   * @param {string} opts.backendUrl  Worker base URL
   * @param {string} opts.appToken    sent as X-App-Token
   * @param {object} [opts.sessionOptions]  allowlisted options for the backend
   * @param {"transceiver"|"recvonly"|"mic"} [opts.audioMode]  how to fill the
   *   required audio section: an empty send/receive transceiver (the docs' no-mic
   *   recipe), a receive-only one (untested), or the real microphone
   * @param {number} [opts.maxReconnects]  automatic reconnects after a failure
   */
  constructor({
    backendUrl,
    appToken,
    sessionOptions = {},
    audioMode = "transceiver",
    maxReconnects = 2,
    iceGatherTimeoutMs = 3000,
    fetchImpl = (...args) => fetch(...args),
    RTCPeerConnectionImpl = globalThis.RTCPeerConnection,
    getUserMedia = (c) => navigator.mediaDevices.getUserMedia(c),
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  }) {
    this.#opts = {
      backendUrl: backendUrl.replace(/\/+$/, ""),
      appToken,
      sessionOptions,
      audioMode,
      maxReconnects,
      iceGatherTimeoutMs,
      fetch: fetchImpl,
      RTCPeerConnection: RTCPeerConnectionImpl,
      getUserMedia,
      sleep,
    };
  }

  get state() {
    return this.#state;
  }

  get recognizing() {
    return this.#recognizing;
  }

  on(type, fn) {
    if (!this.#listeners.has(type)) this.#listeners.set(type, new Set());
    this.#listeners.get(type).add(fn);
    return () => this.#listeners.get(type).delete(fn);
  }

  #emit(type, detail) {
    for (const fn of this.#listeners.get(type) ?? []) {
      try {
        fn(detail);
      } catch (e) {
        console.error(`SignSpeakClient "${type}" listener failed`, e);
      }
    }
  }

  /**
   * Connect with the video track(s) of `videoStream`. Resolves true once the
   * call is set up (admission may still be pending), false on failure (an
   * "error" event says why).
   */
  async connect(videoStream) {
    if (this.#pc || ["minting", "connecting"].includes(this.#state)) {
      throw new Error("already connected; call disconnect() first");
    }
    this.#videoStream = videoStream;
    this.#userHungUp = false;
    this.#reconnects = 0;
    return this.#open();
  }

  /** Send slr.start. Returns false if the session isn't admitted yet. */
  start() {
    return this.#send("slr.start");
  }

  /** Send slr.stop. */
  stop() {
    return this.#send("slr.stop");
  }

  /** Hang up: DELETE the call URL, then close the peer connection. */
  async disconnect() {
    this.#userHungUp = true;
    const callUrl = this.#callUrl;
    const secret = this.#secret;
    // Issue the DELETE first and synchronously, so it is sent even when this
    // runs from a pagehide handler (keepalive lets it outlive the page).
    const hangup = callUrl
      ? this.#opts
          .fetch(callUrl, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${secret}` },
            keepalive: true,
          })
          .catch(() => {})
      : Promise.resolve();
    this.#teardown();
    this.#setState("ended", { reason: "hung_up" });
    await hangup;
  }

  // --- connection ------------------------------------------------------------

  async #open() {
    const gen = ++this.#generation;
    const alive = () => gen === this.#generation;
    try {
      this.#setState("minting");
      const minted = await this.#mintSecret();
      if (!alive()) return false;
      this.#secret = minted.client_secret.value;

      const pc = new this.#opts.RTCPeerConnection({ iceServers: minted.ice_servers ?? [] });
      this.#pc = pc;

      // The data channel must exist before the offer.
      const dc = pc.createDataChannel(DATA_CHANNEL);
      this.#dc = dc;
      dc.onmessage = (m) => alive() && this.#onMessage(m.data);

      // Sign-Speak reads the first media section as audio and the second as
      // video, so audio must be added first.
      await this.#addAudio(pc);
      if (!alive()) return false;
      const videoTracks = this.#videoStream.getVideoTracks();
      if (!videoTracks.length) throw new SignSpeakError({ code: "no_camera", message: "no camera video track" });
      pc.addTrack(videoTracks[0], this.#videoStream);

      pc.onconnectionstatechange = () => {
        if (alive() && pc.connectionState === "failed") {
          this.#emit("error", { code: "connection_failed", message: "WebRTC connection failed", fatal: true });
          this.#onSessionOver("connection_failed");
        }
      };

      this.#setState("connecting");
      await pc.setLocalDescription(await pc.createOffer());
      // No trickle ICE: wait for gathering, then send one complete offer.
      await waitForIceGathering(pc, this.#opts.iceGatherTimeoutMs);
      if (!alive()) return false;

      const res = await this.#opts.fetch(`${API}/realtime/calls`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.#secret}`, "Content-Type": "application/sdp" },
        body: pc.localDescription.sdp,
      });
      if (res.status !== 201) throw await SignSpeakError.from(res);
      const location = res.headers.get("Location");
      if (!location) throw new SignSpeakError({ code: "no_location", message: "call created without a Location header" });
      this.#callUrl = new URL(location, `${API}/`).href;

      const answer = await res.text();
      if (!alive()) return false;
      await pc.setRemoteDescription({ type: "answer", sdp: answer });
      return true;
    } catch (err) {
      if (!alive()) return false;
      this.#emit("error", toErrorDetail(err, true));
      // A failed setup leaves nothing to resume; release what was opened.
      const callUrl = this.#callUrl;
      if (callUrl) {
        this.#opts.fetch(callUrl, { method: "DELETE", headers: { Authorization: `Bearer ${this.#secret}` } }).catch(() => {});
      }
      this.#teardown();
      this.#setState("ended", { reason: err?.code ?? "setup_failed" });
      return false;
    }
  }

  async #mintSecret() {
    let res;
    try {
      res = await this.#opts.fetch(`${this.#opts.backendUrl}/client-secret`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-App-Token": this.#opts.appToken },
        body: JSON.stringify(this.#opts.sessionOptions),
      });
    } catch {
      throw new SignSpeakError({ code: "backend_unreachable", message: "could not reach the backend" });
    }
    if (!res.ok) throw await SignSpeakError.from(res);
    const body = await res.json();
    if (!body?.client_secret?.value) {
      throw new SignSpeakError({ code: "bad_backend_response", message: "backend returned no client secret" });
    }
    return body;
  }

  async #addAudio(pc) {
    switch (this.#opts.audioMode) {
      case "mic": {
        this.#micStream = await this.#opts.getUserMedia({ audio: true, video: false });
        pc.addTrack(this.#micStream.getAudioTracks()[0], this.#micStream);
        break;
      }
      case "recvonly":
        pc.addTransceiver("audio", { direction: "recvonly" });
        break;
      default:
        pc.addTransceiver("audio");
    }
  }

  #teardown() {
    this.#generation++;
    try {
      this.#dc?.close();
    } catch {
      // already closed
    }
    try {
      this.#pc?.close();
    } catch {
      // already closed
    }
    this.#micStream?.getTracks().forEach((t) => t.stop());
    this.#pc = this.#dc = this.#secret = this.#callUrl = this.#micStream = null;
    this.#setRecognizing(false);
  }

  /** The session is over (server ended it or the connection failed): reconnect or stop. */
  async #onSessionOver(reason) {
    const fatalCode = this.#lastFatalCode;
    this.#lastFatalCode = null;
    this.#teardown();
    const final =
      this.#userHungUp || NO_RECONNECT.has(reason) || NO_RECONNECT.has(fatalCode) ||
      this.#reconnects >= this.#opts.maxReconnects;
    if (final) {
      this.#setState("ended", { reason });
      return;
    }
    // ICE restarts aren't supported: start over with a fresh secret.
    this.#reconnects++;
    this.#setState("reconnecting", { reason, attempt: this.#reconnects });
    const gen = this.#generation;
    await this.#opts.sleep(1000 * this.#reconnects);
    if (gen !== this.#generation || this.#userHungUp) return;
    await this.#open();
  }

  // --- events ------------------------------------------------------------------

  #send(type, fields = {}) {
    if (this.#state !== "admitted" || this.#dc?.readyState !== "open") {
      this.#emit("error", { code: "not_ready", message: "not connected yet", fatal: false });
      return false;
    }
    this.#dc.send(JSON.stringify({ type, event_id: newEventId(), ...fields }));
    return true;
  }

  #onMessage(data) {
    let e;
    try {
      e = JSON.parse(data);
    } catch {
      return;
    }
    this.#emit("event", e);

    switch (e.type) {
      case "session.created":
        this.#setState("created");
        break;
      case "session.waiting":
        this.#setState("waiting", { queuePosition: e.queue_position ?? null });
        break;
      case "session.admitted":
        this.#reconnects = 0;
        this.#setState("admitted", { session: e.session });
        break;
      case "session.ended":
        this.#onSessionOver(e.reason);
        break;
      case "slr.started":
        this.#setRecognizing(true);
        break;
      case "slr.stopped":
        this.#setRecognizing(false);
        break;
      case "slr.transcript.delta":
        // text is the whole utterance so far, not an increment.
        this.#emit("partial", { itemId: e.item_id, text: e.text ?? "", segments: e.segments ?? [] });
        break;
      case "slr.transcript.done":
        this.#emit("final", {
          itemId: e.item_id,
          model: e.model,
          text: e.text ?? "",
          segments: e.segments ?? [],
          confidence: e.confidence ?? null,
        });
        break;
      case "sign_activity_detection.activity":
      case "hotsign.activity": // legacy name
        this.#emit("activity", { state: e.state });
        break;
      case "usage.update":
        this.#emit("usage", { inputSeconds: e.usage?.input_seconds ?? 0 });
        break;
      case "error": {
        const err = e.error ?? e;
        const detail = { code: err.code, type: err.type, message: err.message, param: err.param ?? null, fatal: !!e.fatal };
        if (detail.fatal) this.#lastFatalCode = detail.code;
        this.#emit("error", detail);
        break;
      }
    }
  }

  #setState(state, detail = {}) {
    this.#state = state;
    this.#emit("status", { state, ...detail });
  }

  #setRecognizing(on) {
    if (this.#recognizing === on) return;
    this.#recognizing = on;
    this.#emit("recognizing", on);
  }
}

function waitForIceGathering(pc, timeoutMs) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => pc.iceGatheringState === "complete" && done();
    // On timeout, send the candidates gathered so far.
    const timer = setTimeout(done, timeoutMs);
    pc.addEventListener("icegatheringstatechange", check);
  });
}

function newEventId() {
  return `evt_${crypto.randomUUID().replaceAll("-", "")}`;
}

function toErrorDetail(err, fatal) {
  if (err instanceof SignSpeakError) {
    return { status: err.status, code: err.code, type: err.type, message: err.message, param: err.param, requestId: err.requestId, fatal };
  }
  return { code: err?.name ?? "error", message: err?.message ?? String(err), fatal };
}
