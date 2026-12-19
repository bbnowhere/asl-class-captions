// SignSpeakClient against a fake RTCPeerConnection and fetch. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SignSpeakClient } from "../extension/lib/signspeak.js";

class FakeDataChannel {
  readyState = "open";
  sent = [];
  onmessage = null;
  send(s) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = "closed"; }
  deliver(event) { this.onmessage?.({ data: JSON.stringify(event) }); }
}

class FakePeerConnection {
  static instances = [];
  iceGatheringState = "complete";
  connectionState = "new";
  steps = [];
  closed = false;
  constructor(config) {
    this.config = config;
    FakePeerConnection.instances.push(this);
  }
  createDataChannel(label) { this.steps.push(`datachannel:${label}`); this.dc = new FakeDataChannel(); return this.dc; }
  addTransceiver(kind, init) { this.steps.push(`transceiver:${kind}:${init?.direction ?? "sendrecv"}`); }
  addTrack(track) { this.steps.push(`track:${track.kind}`); }
  async createOffer() { this.steps.push("offer"); return { type: "offer", sdp: "v=0 fake-offer" }; }
  async setLocalDescription(d) { this.localDescription = d; }
  async setRemoteDescription(d) { this.remoteDescription = d; }
  addEventListener() {}
  removeEventListener() {}
  close() { this.closed = true; }
}

const camera = { getVideoTracks: () => [{ kind: "video" }] };

function fakeFetch() {
  const calls = [];
  let n = 0;
  const impl = async (url, init = {}) => {
    calls.push({ url, ...init });
    if (url.endsWith("/client-secret")) {
      n++;
      return Response.json({ client_secret: { value: `s8k_cs_${n}`, expires_at: 0 }, ice_servers: [{ urls: "turn:x" }] }, { status: 201 });
    }
    if (url === "https://api.sign-speak.com/v1/realtime/calls") {
      return new Response("v=0 fake-answer", { status: 201, headers: { Location: `/v1/realtime/calls/call_${n}` } });
    }
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    throw new Error(`unexpected fetch ${url}`);
  };
  return { impl, calls };
}

function makeClient(extra = {}) {
  FakePeerConnection.instances = [];
  const f = fakeFetch();
  const client = new SignSpeakClient({
    backendUrl: "https://backend.example/",
    appToken: "tok",
    sessionOptions: { fps: 15 },
    fetchImpl: f.impl,
    RTCPeerConnectionImpl: FakePeerConnection,
    sleep: async () => {},
    ...extra,
  });
  const seen = [];
  for (const type of ["status", "partial", "final", "activity", "usage", "error", "recognizing"]) {
    client.on(type, (d) => seen.push([type, d]));
  }
  return { client, calls: f.calls, seen };
}

test("connect: data channel, then audio before video, then one SDP POST", async () => {
  const { client, calls } = makeClient();
  assert.equal(await client.connect(camera), true);
  const pc = FakePeerConnection.instances[0];

  assert.deepEqual(pc.steps, ["datachannel:sign-speak-events", "transceiver:audio:sendrecv", "track:video", "offer"]);
  assert.deepEqual(pc.config.iceServers, [{ urls: "turn:x" }]);

  assert.equal(calls[0].url, "https://backend.example/client-secret");
  assert.equal(calls[0].headers["X-App-Token"], "tok");
  assert.deepEqual(JSON.parse(calls[0].body), { fps: 15 });

  assert.equal(calls[1].headers.Authorization, "Bearer s8k_cs_1");
  assert.equal(calls[1].headers["Content-Type"], "application/sdp");
  assert.equal(calls[1].body, "v=0 fake-offer");
  assert.equal(pc.remoteDescription.sdp, "v=0 fake-answer");
});

test("recvonly audio mode", async () => {
  const { client } = makeClient({ audioMode: "recvonly" });
  await client.connect(camera);
  assert.equal(FakePeerConnection.instances[0].steps[1], "transceiver:audio:recvonly");
});

test("server events become client events; start/stop only once admitted", async () => {
  const { client, seen } = makeClient();
  await client.connect(camera);
  const dc = FakePeerConnection.instances[0].dc;

  assert.equal(client.start(), false); // not admitted yet
  dc.deliver({ type: "session.created" });
  dc.deliver({ type: "session.waiting", queue_position: 2 });
  dc.deliver({ type: "session.admitted", session: { id: "call_1" } });
  assert.equal(client.start(), true);
  assert.equal(dc.sent[0].type, "slr.start");
  assert.match(dc.sent[0].event_id, /^evt_/);

  dc.deliver({ type: "slr.started" });
  dc.deliver({ type: "slr.transcript.delta", item_id: "i1", text: "HELLO" });
  dc.deliver({ type: "slr.transcript.done", item_id: "i1", model: "iris.5.glance", text: "Hello.", segments: [{ id: "seg_1" }], confidence: 0.8 });
  dc.deliver({ type: "sign_activity_detection.activity", state: "signing" });
  dc.deliver({ type: "usage.update", usage: { input_seconds: 3.3 } });
  dc.deliver({ type: "slr.stopped" });

  const pick = (type) => seen.filter(([t]) => t === type).map(([, d]) => d);
  assert.deepEqual(pick("status").map((s) => s.state), ["minting", "connecting", "created", "waiting", "admitted"]);
  assert.equal(pick("status")[3].queuePosition, 2);
  assert.deepEqual(pick("partial"), [{ itemId: "i1", text: "HELLO", segments: [] }]);
  assert.equal(pick("final")[0].text, "Hello.");
  assert.equal(pick("final")[0].confidence, 0.8);
  assert.deepEqual(pick("activity"), [{ state: "signing" }]);
  assert.deepEqual(pick("usage"), [{ inputSeconds: 3.3 }]);
  assert.deepEqual(pick("recognizing"), [true, false]);
});

test("disconnect DELETEs the absolute call URL with the client secret", async () => {
  const { client, calls } = makeClient();
  await client.connect(camera);
  await client.disconnect();
  const del = calls.find((c) => c.method === "DELETE");
  assert.equal(del.url, "https://api.sign-speak.com/v1/realtime/calls/call_1");
  assert.equal(del.headers.Authorization, "Bearer s8k_cs_1");
  assert.equal(FakePeerConnection.instances[0].closed, true);
  assert.equal(client.state, "ended");
});

test("worker_error reconnects with a fresh secret", async () => {
  const { client, calls } = makeClient();
  await client.connect(camera);
  const dc = FakePeerConnection.instances[0].dc;
  dc.deliver({ type: "error", error: { code: "internal_error", message: "boom" }, fatal: true });
  dc.deliver({ type: "session.ended", reason: "worker_error" });
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(FakePeerConnection.instances.length, 2);
  assert.equal(FakePeerConnection.instances[0].closed, true);
  const sdpPosts = calls.filter((c) => c.url.endsWith("/realtime/calls"));
  assert.equal(sdpPosts[1].headers.Authorization, "Bearer s8k_cs_2");
});

test("quota_exceeded does not reconnect", async () => {
  const { client, seen } = makeClient();
  await client.connect(camera);
  const dc = FakePeerConnection.instances[0].dc;
  dc.deliver({ type: "error", error: { code: "quota_exceeded", message: "q" }, fatal: true });
  dc.deliver({ type: "session.ended", reason: "quota_exceeded" });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(FakePeerConnection.instances.length, 1);
  assert.equal(client.state, "ended");
  assert.ok(seen.some(([t, d]) => t === "error" && d.code === "quota_exceeded" && d.fatal));
});

test("backend error is reported and nothing is left open", async () => {
  const { client, seen } = makeClient({
    fetchImpl: async () =>
      Response.json({ error: { type: "invalid_request_error", code: "insufficient_credits", message: "no credits" }, request_id: "req_1" }, { status: 402 }),
  });
  assert.equal(await client.connect(camera), false);
  const err = seen.find(([t]) => t === "error")[1];
  assert.equal(err.status, 402);
  assert.equal(err.code, "insufficient_credits");
  assert.equal(FakePeerConnection.instances.length, 0);
  assert.equal(client.state, "ended");
});
