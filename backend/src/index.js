// Cloudflare Worker: mints short-lived Sign-Speak client secrets for the
// teacher panel. The s8k_sk_ secret key lives only in a Worker secret and is
// never returned to the browser.
//
// Routes:
//   POST /client-secret   body: optional allowlisted options (see session-config.js)
//   GET  /health
//
// Env:
//   SIGN_SPEAK_SECRET_KEY  (secret)  s8k_sk_... key
//   APP_TOKEN              (secret)  shared token the panel sends as X-App-Token
//   ALLOWED_ORIGINS        (var)     comma-separated origins allowed by CORS

import { buildSessionRequest, ConfigError } from "./session-config.js";

const SIGN_SPEAK_URL = "https://api.sign-speak.com/v1/realtime/client_secrets";
const MAX_BODY_BYTES = 4096;

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    const { pathname } = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: cors ? 204 : 403, headers: cors ?? {} });
    }
    if (cors === null) {
      return error(403, "permission_error", "origin_not_allowed", "origin not allowed", null, null);
    }

    if (pathname === "/health" && request.method === "GET") {
      return json(200, { ok: true }, cors);
    }

    if (pathname !== "/client-secret") {
      return error(404, "not_found_error", "not_found", "no such route", null, cors);
    }
    if (request.method !== "POST") {
      return error(405, "invalid_request_error", "method_not_allowed", "use POST", null, cors);
    }

    return handleClientSecret(request, env, cors);
  },
};

async function handleClientSecret(request, env, cors) {
  if (!env.SIGN_SPEAK_SECRET_KEY || !env.APP_TOKEN) {
    return error(500, "api_error", "server_misconfigured", "backend secrets are not set", null, cors);
  }
  if (!(await sameSecret(request.headers.get("X-App-Token") ?? "", env.APP_TOKEN))) {
    return error(401, "authentication_error", "invalid_app_token", "missing or wrong X-App-Token", null, cors);
  }

  let options;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return error(413, "invalid_request_error", "payload_too_large", "options body too large", null, cors);
    }
    options = text.trim() ? JSON.parse(text) : {};
  } catch {
    return error(400, "invalid_request_error", "invalid_json", "body must be JSON", null, cors);
  }

  let built;
  try {
    built = buildSessionRequest(options);
  } catch (e) {
    if (e instanceof ConfigError) {
      return error(400, "invalid_request_error", "invalid_parameter", e.message, e.param, cors);
    }
    throw e;
  }

  const headers = {
    Authorization: `Bearer ${env.SIGN_SPEAK_SECRET_KEY}`,
    "Content-Type": "application/json",
  };
  if (built.betas.length) headers["Sign-Speak-Beta"] = built.betas.join(",");

  let upstream;
  try {
    upstream = await fetch(SIGN_SPEAK_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(built.body),
    });
  } catch {
    return error(502, "api_error", "upstream_unreachable", "could not reach Sign-Speak", null, cors);
  }

  // Pass Sign-Speak's status and JSON body through unchanged (success or
  // error), so the panel can show e.g. 402 insufficient_credits.
  const text = await upstream.text();
  try {
    JSON.parse(text);
  } catch {
    return error(502, "api_error", "bad_upstream_response",
      `Sign-Speak returned HTTP ${upstream.status} without JSON`, null, cors);
  }
  const passHeaders = { "Content-Type": "application/json", "Cache-Control": "no-store", ...(cors ?? {}) };
  const retryAfter = upstream.headers.get("Retry-After");
  if (retryAfter) passHeaders["Retry-After"] = retryAfter;
  return new Response(text, { status: upstream.status, headers: passHeaders });
}

/** CORS headers for an allowed Origin, {} when there is no Origin (curl), null when refused. */
function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return {};
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-App-Token",
    "Access-Control-Expose-Headers": "Retry-After",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

/** Constant-time comparison: hash both sides so length doesn't leak either. */
async function sameSecret(given, expected) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function json(status, body, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...(cors ?? {}) },
  });
}

// Same shape as Sign-Speak errors, so the panel handles both the same way.
function error(status, type, code, message, param, cors) {
  return json(status, { error: { type, code, message, param }, request_id: null }, cors);
}
