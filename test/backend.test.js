// Worker tests. Sign-Speak is mocked by replacing globalThis.fetch; nothing
// leaves the machine.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../backend/src/index.js";

const ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const ENV = {
  SIGN_SPEAK_SECRET_KEY: "s8k_sk_test",
  APP_TOKEN: "app-token-test",
  ALLOWED_ORIGINS: ORIGIN,
};

const realFetch = globalThis.fetch;
let calls;

function mockSignSpeak(status, body, headers = {}) {
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
  };
}

function post(body, headers = {}) {
  return new Request("https://backend.example/client-secret", {
    method: "POST",
    headers: { "X-App-Token": ENV.APP_TOKEN, Origin: ORIGIN, ...headers },
    body,
  });
}

beforeEach(() => { calls = []; });
afterEach(() => { globalThis.fetch = realFetch; });

const SECRET = {
  id: "cs_1",
  object: "realtime.client_secret",
  client_secret: { value: "s8k_cs_abc", expires_at: 1798000000 },
  ice_servers: [{ urls: "turn:turn.example" }],
};

test("mints a secret with the secret key, never exposing it", async () => {
  mockSignSpeak(201, SECRET);
  const res = await worker.fetch(post(""), ENV);
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  const text = await res.text();
  assert.ok(!text.includes("s8k_sk_"));
  assert.deepEqual(JSON.parse(text), SECRET);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.sign-speak.com/v1/realtime/client_secrets");
  assert.equal(calls[0].init.headers.Authorization, "Bearer s8k_sk_test");
  assert.equal(calls[0].init.headers["Sign-Speak-Beta"], undefined);
  assert.equal(JSON.parse(calls[0].init.body).session.slr.model, "iris.5.glance");
});

test("sign activity detection option sends the beta header", async () => {
  mockSignSpeak(201, SECRET);
  await worker.fetch(post(JSON.stringify({ sign_activity_detection: true })), ENV);
  assert.equal(calls[0].init.headers["Sign-Speak-Beta"], "sign-activity-detection");
});

test("wrong or missing app token is refused before calling Sign-Speak", async () => {
  mockSignSpeak(201, SECRET);
  for (const token of ["nope", ""]) {
    const res = await worker.fetch(post("", { "X-App-Token": token }), ENV);
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error.code, "invalid_app_token");
  }
  assert.equal(calls.length, 0);
});

test("passes Sign-Speak errors through with their status", async () => {
  const cases = [
    [402, "insufficient_credits"],
    [403, "beta_required"],
    [429, "quota_exceeded"],
  ];
  for (const [status, code] of cases) {
    const body = { error: { type: "x", code, message: "m", param: null }, request_id: "req_1" };
    mockSignSpeak(status, body);
    const res = await worker.fetch(post(""), ENV);
    assert.equal(res.status, status);
    assert.deepEqual(await res.json(), body);
  }
});

test("bad options give 400 invalid_parameter without calling Sign-Speak", async () => {
  mockSignSpeak(201, SECRET);
  const res = await worker.fetch(post(JSON.stringify({ model: "slr.4.md" })), ENV);
  assert.equal(res.status, 400);
  const { error } = await res.json();
  assert.equal(error.code, "invalid_parameter");
  assert.equal(error.param, "model");

  const res2 = await worker.fetch(post("{not json"), ENV);
  assert.equal(res2.status, 400);
  assert.equal(calls.length, 0);
});

test("unknown origin is refused; no Origin (curl) is allowed", async () => {
  mockSignSpeak(201, SECRET);
  const res = await worker.fetch(post("", { Origin: "https://evil.example" }), ENV);
  assert.equal(res.status, 403);

  const curl = new Request("https://backend.example/client-secret", {
    method: "POST",
    headers: { "X-App-Token": ENV.APP_TOKEN },
  });
  assert.equal((await worker.fetch(curl, ENV)).status, 201);
});

test("CORS preflight", async () => {
  const pre = (origin) =>
    worker.fetch(new Request("https://backend.example/client-secret", { method: "OPTIONS", headers: { Origin: origin } }), ENV);
  const ok = await pre(ORIGIN);
  assert.equal(ok.status, 204);
  assert.match(ok.headers.get("Access-Control-Allow-Headers"), /X-App-Token/);
  assert.equal((await pre("https://evil.example")).status, 403);
});

test("network failure gives 502", async () => {
  globalThis.fetch = async () => { throw new TypeError("network"); };
  const res = await worker.fetch(post(""), ENV);
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error.code, "upstream_unreachable");
});

test("missing secrets fail closed", async () => {
  const res = await worker.fetch(post(""), { ...ENV, APP_TOKEN: undefined });
  assert.equal(res.status, 500);
});

test("other routes and methods", async () => {
  assert.equal((await worker.fetch(new Request("https://backend.example/nope"), ENV)).status, 404);
  assert.equal((await worker.fetch(new Request("https://backend.example/client-secret"), ENV)).status, 405);
  assert.equal((await worker.fetch(new Request("https://backend.example/health"), ENV)).status, 200);
});
