import { test } from "node:test";
import assert from "node:assert/strict";
import { ReviewQueue, SentenceSplitter } from "../extension/lib/review-queue.js";

test("queue: oldest first, take/discard/restore", () => {
  const q = new ReviewQueue();
  q.add({ text: "Hello!" });
  q.add({ text: "  My name is Alok.  " });
  q.add({ text: "   " }); // ignored
  assert.equal(q.size, 2);
  assert.equal(q.top().text, "Hello!");

  const sent = q.takeTop();
  assert.equal(sent.text, "Hello!");
  assert.equal(q.top().text, "My name is Alok.");

  q.restoreTop(sent);
  assert.equal(q.top().text, "Hello!");
  assert.equal(q.takeTop().text, "Hello!");
  assert.equal(q.takeTop().text, "My name is Alok.");
  assert.equal(q.takeTop(), null);
});

test("queue: edit keeps the original and marks edits; blank edit removes", () => {
  const q = new ReviewQueue();
  const a = q.add({ text: "My name is Alek." });
  const b = q.add({ text: "A, B." });
  assert.ok(q.edit(a.id, "My name is Alok."));
  assert.deepEqual(
    (({ text, original, edited }) => ({ text, original, edited }))(q.top()),
    { text: "My name is Alok.", original: "My name is Alek.", edited: true },
  );
  q.edit(b.id, "  ");
  assert.equal(q.size, 1);
  assert.equal(q.edit(999, "x"), false);
});

test("queue: returned items are copies", () => {
  const q = new ReviewQueue();
  q.add({ text: "Hi" });
  q.top().text = "changed";
  q.items[0].text = "changed";
  assert.equal(q.top().text, "Hi");
});

// The done event from the first real test (Dec 19), trimmed.
const DONE = {
  itemId: "item_9df4",
  text: "Hello! My name is Alok. I work as an SSO. A, B.",
  confidence: 0.807,
  segments: [
    { id: "seg_1", start: 4.933, end: 6.2, text: "Hello!" },
    { id: "seg_2", start: 6.533, end: 9.4, text: "My name is Alok." },
    { id: "seg_3", start: 12.133, end: 16.333, text: "I work as an SSO." },
    { id: "seg_4", start: 39.2, end: 43.667, text: "A, B." },
  ],
};

test("splitter: a done result becomes one sentence per segment", () => {
  const s = new SentenceSplitter();
  const out = s.fromDone(DONE);
  assert.deepEqual(out.map((x) => x.text), ["Hello!", "My name is Alok.", "I work as an SSO.", "A, B."]);
  assert.equal(out[1].segmentId, "seg_2");
  assert.equal(out[1].confidence, 0.807);
});

test("splitter: no segments falls back to the whole text", () => {
  assert.deepEqual(new SentenceSplitter().fromDone({ itemId: "i", text: "Hi.", segments: [] }).map((x) => x.text), ["Hi."]);
});

test("splitter: deltas without status (manual mode) queue nothing", () => {
  const s = new SentenceSplitter();
  assert.deepEqual(s.fromDelta({ itemId: "i", segments: [{ id: "a", start: 0, end: 3, text: "I don't know." }] }), []);
});

test("splitter: continuous mode queues final segments once, then done adds only the rest", () => {
  const s = new SentenceSplitter();
  const d1 = s.fromDelta({ itemId: "i", segments: [
    { id: "a", start: 0, end: 1.5, text: "Hello!", status: "final" },
    { id: "b", start: 1.6, end: 3, text: "My name", status: "tentative" },
  ] });
  assert.deepEqual(d1.map((x) => x.text), ["Hello!"]);
  const d2 = s.fromDelta({ itemId: "i", segments: [
    { id: "a", start: 0, end: 1.5, text: "Hello!", status: "final" },
    { id: "b", start: 1.6, end: 3.2, text: "My name is Alok.", status: "final" },
  ] });
  assert.deepEqual(d2.map((x) => x.text), ["My name is Alok."]);
  const done = s.fromDone({ itemId: "i", text: "", confidence: 0.9, segments: [
    { id: "a", start: 0, end: 1.5, text: "Hello!" },
    { id: "b", start: 1.6, end: 3.2, text: "My name is Alok." },
    { id: "c", start: 3.5, end: 5, text: "I teach ASL." },
  ] });
  assert.deepEqual(done.map((x) => x.text), ["I teach ASL."]);
});
