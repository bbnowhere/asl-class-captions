// Zoom caption sender with a fake fetch and in-memory storage. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SeqCounter, captionUrl, checkTokenUrl, sendCaption, FORBIDDEN_TIP } from "../extension/lib/zoom.js";

const TOKEN = "https://wmcc.zoom.us/closedcaption?id=123&ns=abc%2Fdef&expire=86400&sparams=id%2Cns%2Cexpire&signature=x~y";

function memoryStorage() {
  const data = {};
  return {
    data,
    async get(key) { return key in data ? { [key]: data[key] } : {}; },
    async set(obj) { Object.assign(data, obj); },
  };
}

test("caption URL appends seq and lang without touching the token", () => {
  assert.equal(captionUrl(TOKEN, 7), `${TOKEN}&seq=7&lang=en-US`);
});

test("token URL check", () => {
  assert.equal(checkTokenUrl(TOKEN), null);
  assert.match(checkTokenUrl("not a url"), /isn't a URL/);
  assert.equal(checkTokenUrl("https://us04wmcc.zoom.us/closedcaption?id=1&ns=x&expire=108000&signature=a.b-c_d"), null);
  assert.match(checkTokenUrl("https://evil.example/closedcaption?id=1"), /wmcc\.zoom\.us/);
  assert.match(checkTokenUrl("https://wmcc.zoom.us.evil.example/closedcaption?id=1"), /wmcc\.zoom\.us/);
  assert.match(checkTokenUrl("https://zoom.us/closedcaption?id=1"), /wmcc\.zoom\.us/);
  assert.match(checkTokenUrl("http://wmcc.zoom.us/closedcaption?id=1"), /wmcc\.zoom\.us/);
});

test("seq strictly increases per token and survives a new counter (panel reload)", async () => {
  const storage = memoryStorage();
  const a = new SeqCounter(storage);
  assert.deepEqual(await Promise.all([a.next(TOKEN), a.next(TOKEN), a.next(TOKEN)]), [1, 2, 3]);
  const b = new SeqCounter(storage);
  assert.equal(await b.next(TOKEN), 4);
  // A new token (new meeting) starts its own count.
  assert.equal(await b.next(`${TOKEN}2`), 1);
});

function fakeZoom(statuses) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, ...init });
    const s = statuses.shift();
    if (s === "network") throw new TypeError("failed to fetch");
    return new Response("", { status: s });
  };
  return { impl, calls };
}

test("sends text/plain and reports the seq", async () => {
  const zoom = fakeZoom([200]);
  const r = await sendCaption({ tokenUrl: TOKEN, text: "Hello class", counter: new SeqCounter(memoryStorage()), fetchImpl: zoom.impl });
  assert.deepEqual(r, { ok: true, status: 200, seq: 1 });
  assert.equal(zoom.calls[0].url, `${TOKEN}&seq=1&lang=en-US`);
  assert.equal(zoom.calls[0].headers["Content-Type"], "text/plain");
  assert.equal(zoom.calls[0].body, "Hello class");
});

test("retries once on 5xx or network error, with a new seq", async () => {
  for (const first of [502, "network"]) {
    const zoom = fakeZoom([first, 200]);
    const r = await sendCaption({ tokenUrl: TOKEN, text: "x", counter: new SeqCounter(memoryStorage()), fetchImpl: zoom.impl });
    assert.equal(r.ok, true);
    assert.equal(r.seq, 2);
    assert.equal(zoom.calls.length, 2);
  }
  const zoom = fakeZoom([500, 500, 200]);
  const r = await sendCaption({ tokenUrl: TOKEN, text: "x", counter: new SeqCounter(memoryStorage()), fetchImpl: zoom.impl });
  assert.equal(r.ok, false);
  assert.equal(zoom.calls.length, 2);
});

test("403 and 404 are not retried and explain what to do", async () => {
  const z403 = fakeZoom([403]);
  const r = await sendCaption({ tokenUrl: TOKEN, text: "x", counter: new SeqCounter(memoryStorage()), fetchImpl: z403.impl });
  assert.equal(r.code, "forbidden");
  assert.equal(r.message, FORBIDDEN_TIP);
  assert.equal(z403.calls.length, 1);

  const z404 = fakeZoom([404]);
  const r2 = await sendCaption({ tokenUrl: TOKEN, text: "x", counter: new SeqCounter(memoryStorage()), fetchImpl: z404.impl });
  assert.equal(r2.code, "token_expired");
  assert.equal(z404.calls.length, 1);
});

test("a bad token URL is refused without a request", async () => {
  const zoom = fakeZoom([]);
  const r = await sendCaption({ tokenUrl: "", text: "x", counter: new SeqCounter(memoryStorage()), fetchImpl: zoom.impl });
  assert.equal(r.code, "bad_token_url");
  assert.equal(zoom.calls.length, 0);
});
