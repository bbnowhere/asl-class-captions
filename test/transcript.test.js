import { test } from "node:test";
import assert from "node:assert/strict";
import { Transcript, srtTime, readingTimeMs, exportFileName } from "../extension/lib/transcript.js";

const T0 = Date.parse("2026-12-19T18:00:00.000Z");
const at = (s) => new Date(T0 + s * 1000);

function sample() {
  const t = new Transcript();
  t.add({ text: "Hello!", sentAt: at(0), seq: 1 });
  t.add({ text: "My name is Alok.", sentAt: at(1.5), seq: 2 });
  t.add({ text: "Today we will practice fingerspelling names and numbers.", sentAt: at(20), seq: 3 });
  return t;
}

test("srt time format", () => {
  assert.equal(srtTime(0), "00:00:00,000");
  assert.equal(srtTime(3_723_045), "01:02:03,045");
});

test("reading time is clamped to 2–7 s", () => {
  assert.equal(readingTimeMs("Hi"), 2000);
  assert.equal(readingTimeMs("x".repeat(60)), 4000);
  assert.equal(readingTimeMs("x".repeat(500)), 7000);
});

test("srt: numbered blocks, ends at the next caption or after reading time", () => {
  assert.equal(
    sample().toSrt(),
    [
      "1\n00:00:00,000 --> 00:00:01,500\nHello!\n",
      "2\n00:00:01,500 --> 00:00:03,500\nMy name is Alok.\n",
      "3\n00:00:20,000 --> 00:00:23,733\nToday we will practice fingerspelling names and numbers.\n",
    ].join("\n"),
  );
});

test("srt: custom start offsets every caption", () => {
  const srt = sample().toSrt({ start: at(-60) });
  assert.match(srt, /^1\n00:01:00,000 --> 00:01:01,500\n/);
});

test("txt: header and one timestamped line per caption", () => {
  assert.equal(
    sample().toTxt({ timeZone: "UTC" }),
    "ASL Class Captions transcript, December 19, 2026\n\n" +
      "[18:00:00] Hello!\n[18:00:01] My name is Alok.\n[18:00:20] Today we will practice fingerspelling names and numbers.\n",
  );
});

test("empty transcript exports empty strings", () => {
  const t = new Transcript();
  assert.equal(t.toTxt(), "");
  assert.equal(t.toSrt(), "");
});

test("round-trips through JSON (for storage)", () => {
  const t = sample();
  const back = new Transcript(JSON.parse(JSON.stringify(t)));
  assert.equal(back.size, 3);
  assert.equal(back.toSrt(), t.toSrt());
  back.clear();
  assert.equal(back.size, 0);
  assert.equal(t.size, 3);
});

test("export file name", () => {
  assert.equal(exportFileName("srt", new Date(2026, 11, 19, 9, 5)), "asl-captions-2026-12-19-0905.srt");
});
