import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSessionRequest, ConfigError } from "../backend/src/session-config.js";

test("defaults: manual start/stop, no beta header", () => {
  const { body, betas } = buildSessionRequest({});
  assert.deepEqual(body, {
    expires_after_seconds: 60,
    session: {
      modalities: ["slr"],
      slr: {
        model: "iris.5.glance",
        fps: 15,
        interim: { model: "iris.5.glimpse", rate_hz: 2 },
      },
    },
  });
  assert.deepEqual(betas, []);
});

test("undefined input means defaults", () => {
  assert.deepEqual(buildSessionRequest(undefined), buildSessionRequest({}));
});

test("sign activity detection adds the block and the beta name", () => {
  const { body, betas } = buildSessionRequest({ sign_activity_detection: true, autotrigger: true });
  assert.deepEqual(body.session.slr.sign_activity_detection, { enabled: true, autotrigger: true });
  assert.deepEqual(betas, ["sign-activity-detection"]);
});

test("autotrigger without detection is rejected", () => {
  assert.throws(() => buildSessionRequest({ autotrigger: true }), (e) => e.param === "autotrigger");
});

test("unknown keys are rejected, so the client can't pick models or modalities", () => {
  for (const key of ["model", "modalities", "session", "slg"]) {
    assert.throws(() => buildSessionRequest({ [key]: "x" }), (e) => e instanceof ConfigError && e.param === key);
  }
});

test("ranges", () => {
  const bad = [
    { expires_after_seconds: 9 },
    { expires_after_seconds: 601 },
    { expires_after_seconds: 30.5 },
    { fps: 24 },
    { interim_rate_hz: 0 },
    { interim_rate_hz: 31 },
    { interim_rate_hz: "2" },
    { sign_activity_detection: "yes" },
  ];
  for (const opts of bad) assert.throws(() => buildSessionRequest(opts), ConfigError, JSON.stringify(opts));

  const { body } = buildSessionRequest({ expires_after_seconds: 600, fps: 30, interim_rate_hz: 30 });
  assert.equal(body.expires_after_seconds, 600);
  assert.equal(body.session.slr.fps, 30);
  assert.equal(body.session.slr.interim.rate_hz, 30);
});

test("non-object input is rejected", () => {
  for (const input of [[], "x", 5, true]) assert.throws(() => buildSessionRequest(input), ConfigError);
});

test("continuous recognition adds its flag and beta name", () => {
  const { body, betas } = buildSessionRequest({ continuous: true, eagerness: "eager", sign_activity_detection: true });
  assert.equal(body.session.slr.continuous, true);
  assert.equal(body.session.slr.eagerness, "eager");
  assert.deepEqual(betas, ["sign-activity-detection", "slr-continuous"]);
  assert.throws(() => buildSessionRequest({ eagerness: "eager" }), (e) => e.param === "eagerness");
  assert.throws(() => buildSessionRequest({ continuous: true, eagerness: "fast" }), (e) => e.param === "eagerness");
});
