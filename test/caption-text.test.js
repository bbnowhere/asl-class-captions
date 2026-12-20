import { test } from "node:test";
import assert from "node:assert/strict";
import { captionText, cleanName, MAX_NAME_LENGTH } from "../extension/lib/caption-text.js";

test("no name: the sentence as is", () => {
  assert.equal(captionText("Hello everyone!", ""), "Hello everyone!");
  assert.equal(captionText("Hello everyone!", undefined), "Hello everyone!");
  assert.equal(captionText("Hello everyone!", "   "), "Hello everyone!");
});

test("name goes in front of the sentence", () => {
  assert.equal(captionText("Hello everyone!", "Alok"), "Alok: Hello everyone!");
});

test("names are tidied", () => {
  assert.equal(cleanName("  Alok   Kumar  "), "Alok Kumar");
  assert.equal(cleanName("Alok:"), "Alok");
  assert.equal(cleanName("Teacher Alok : "), "Teacher Alok");
  assert.equal(captionText("Hi.", "Alok:"), "Alok: Hi.");
});

test("long names are cut to the maximum length", () => {
  const name = cleanName("x".repeat(100));
  assert.equal(name.length, MAX_NAME_LENGTH);
});
