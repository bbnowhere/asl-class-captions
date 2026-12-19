// Review-first caption queue (pure logic, no DOM).
//
// Recognized sentences wait here until the teacher sends (Enter) or
// discards (Esc) them. The oldest item is the "top": it is sent first.

export class ReviewQueue {
  #items = [];
  #nextId = 1;

  get items() {
    return this.#items.map((item) => ({ ...item }));
  }

  get size() {
    return this.#items.length;
  }

  top() {
    return this.#items[0] ? { ...this.#items[0] } : null;
  }

  /** Add a sentence. Blank text is ignored. Returns the new item or null. */
  add({ text, confidence = null, itemId = null, segmentId = null }) {
    const clean = (text ?? "").trim();
    if (!clean) return null;
    const item = { id: this.#nextId++, text: clean, original: clean, confidence, itemId, segmentId, edited: false };
    this.#items.push(item);
    return { ...item };
  }

  /** Replace an item's text. Editing to blank removes it. */
  edit(id, text) {
    const item = this.#items.find((i) => i.id === id);
    if (!item) return false;
    const clean = text.trim();
    if (!clean) return this.remove(id);
    item.text = clean;
    item.edited = clean !== item.original;
    return true;
  }

  remove(id) {
    const index = this.#items.findIndex((i) => i.id === id);
    if (index === -1) return false;
    this.#items.splice(index, 1);
    return true;
  }

  /** Remove and return the top item (to send it), or null. */
  takeTop() {
    return this.#items.shift() ?? null;
  }

  /** Put an item back on top, e.g. after a failed send. */
  restoreTop(item) {
    this.#items.unshift(item);
  }
}

/**
 * Turns recognition results into queue-sized sentences.
 *
 * A finished result (slr.transcript.done) has segments, roughly one per
 * sentence; each becomes its own queue item so junk can be dropped alone.
 * With continuous recognition, segments can also become "final" inside
 * deltas before the result is done; those are queued right away, and the
 * done event then only adds what came after them.
 */
export class SentenceSplitter {
  #lastEnd = new Map(); // itemId -> end time of the last segment queued

  /** From slr.transcript.delta: segments whose status is "final". */
  fromDelta({ itemId, segments = [] }) {
    const last = this.#lastEnd.get(itemId) ?? -Infinity;
    const fresh = segments.filter((s) => s.status === "final" && s.end > last + 0.01);
    if (fresh.length) this.#lastEnd.set(itemId, Math.max(...fresh.map((s) => s.end)));
    return fresh.map((s) => ({ text: s.text, segmentId: s.id ?? null, itemId, confidence: null }));
  }

  /** From slr.transcript.done: every segment not already queued from a delta. */
  fromDone({ itemId, text, segments = [], confidence = null }) {
    const last = this.#lastEnd.get(itemId) ?? -Infinity;
    this.#lastEnd.delete(itemId);
    if (!segments.length) return [{ text, segmentId: null, itemId, confidence }];
    return segments
      .filter((s) => s.end > last + 0.01)
      .map((s) => ({ text: s.text, segmentId: s.id ?? null, itemId, confidence }));
  }
}
