// Builds the Sign-Speak client-secret request from a small, allowlisted set of
// options the panel may send. Sign-Speak locks session config at mint time
// (session.update is rejected), so this is the only place it can be chosen.
//
// Ranges come from the client-secret API reference:
// https://docs.sign-speak.com/api-reference/realtime/create-a-client-secret-for-one-real-time-session.md

export const FINAL_MODEL = "iris.5.glance";
export const INTERIM_MODEL = "iris.5.glimpse";

export const DEFAULT_OPTIONS = Object.freeze({
  expires_after_seconds: 60,
  fps: 15,
  interim_rate_hz: 2,
  // Off by default: sign activity detection is billed per connected minute.
  sign_activity_detection: false,
  autotrigger: false,
  // Preview: segments become final while signing continues.
  continuous: false,
});

const RULES = {
  expires_after_seconds: (v) =>
    Number.isInteger(v) && v >= 10 && v <= 600 ? null : "must be an integer from 10 to 600",
  fps: (v) => (v === 15 || v === 30 ? null : "must be 15 or 30"),
  interim_rate_hz: (v) =>
    typeof v === "number" && v > 0 && v <= 30 ? null : "must be a number above 0 and at most 30",
  sign_activity_detection: (v) => (typeof v === "boolean" ? null : "must be true or false"),
  autotrigger: (v) => (typeof v === "boolean" ? null : "must be true or false"),
  continuous: (v) => (typeof v === "boolean" ? null : "must be true or false"),
  eagerness: (v) =>
    ["eager", "balanced", "patient"].includes(v) ? null : "must be eager, balanced or patient",
};

export class ConfigError extends Error {
  constructor(param, message) {
    super(message);
    this.param = param;
  }
}

/**
 * @param {unknown} input options object from the panel (may be empty or undefined)
 * @returns {{ body: object, betas: string[] }} the Sign-Speak request body and
 *   the preview names to send in the Sign-Speak-Beta header
 * @throws {ConfigError} on unknown keys or out-of-range values
 */
export function buildSessionRequest(input) {
  if (input === undefined || input === null) input = {};
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new ConfigError(null, "options must be a JSON object");
  }

  for (const [key, value] of Object.entries(input)) {
    const rule = RULES[key];
    if (!rule) throw new ConfigError(key, `unknown option "${key}"`);
    const problem = rule(value);
    if (problem) throw new ConfigError(key, `${key} ${problem}`);
  }

  const opts = { ...DEFAULT_OPTIONS, ...input };
  if (opts.autotrigger && !opts.sign_activity_detection) {
    throw new ConfigError("autotrigger", "autotrigger needs sign_activity_detection: true");
  }
  if (opts.eagerness !== undefined && !opts.continuous) {
    throw new ConfigError("eagerness", "eagerness needs continuous: true");
  }

  const slr = {
    model: FINAL_MODEL,
    fps: opts.fps,
    interim: { model: INTERIM_MODEL, rate_hz: opts.interim_rate_hz },
  };
  const betas = [];
  if (opts.sign_activity_detection) {
    slr.sign_activity_detection = { enabled: true, autotrigger: opts.autotrigger };
    betas.push("sign-activity-detection");
  }
  if (opts.continuous) {
    slr.continuous = true;
    if (opts.eagerness) slr.eagerness = opts.eagerness;
    betas.push("slr-continuous");
  }

  return {
    body: {
      expires_after_seconds: opts.expires_after_seconds,
      session: { modalities: ["slr"], slr },
    },
    betas,
  };
}
