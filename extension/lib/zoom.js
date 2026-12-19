// Zoom third-party closed caption API.
//
// The meeting host copies an "API token" URL from Zoom. Each caption is a
// POST of plain text to  <token URL>&seq=N&lang=en-US.  seq must strictly
// increase and must never be reused for a token, so the last seq used is
// stored per token (in chrome.storage.local) and survives panel reloads.

// Caption hosts are wmcc.zoom.us or a regional one such as us04wmcc.zoom.us.
export const ZOOM_HOST_PATTERN = /^[a-z0-9-]*wmcc\.zoom\.us$/;
const SEQ_PREFIX = "zoomSeq:";

export const FORBIDDEN_TIP =
  "Zoom refused the caption (403). Turn off Zoom's automatic captions for this meeting, or copy a fresh API token from Zoom.";
export const EXPIRED_TIP =
  "Zoom doesn't know this token (404). The meeting may have ended. Copy a fresh API token from Zoom.";

/** Check a pasted token URL. Returns an error message, or null if it looks right. */
export function checkTokenUrl(tokenUrl) {
  let url;
  try {
    url = new URL(tokenUrl.trim());
  } catch {
    return "That isn't a URL. In Zoom, use Captions > third-party CC service > Copy API token.";
  }
  if (url.protocol !== "https:" || !ZOOM_HOST_PATTERN.test(url.hostname)) {
    return "Expected a Zoom API token URL like https://wmcc.zoom.us/closedcaption?... (regional hosts such as us04wmcc.zoom.us work too)";
  }
  return null;
}

/**
 * The URL for one caption. Appends to the token URL as-is: re-encoding its
 * query string (e.g. with URLSearchParams) could alter the token.
 */
export function captionUrl(tokenUrl, seq, lang = "en-US") {
  const base = tokenUrl.trim();
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}seq=${encodeURIComponent(seq)}&lang=${encodeURIComponent(lang)}`;
}

/**
 * Hands out seq numbers per token, persisting each one before it is used, so
 * a number is never handed out twice even if the caller crashes mid-send.
 * Calls are serialized so concurrent sends can't read the same last value.
 */
export class SeqCounter {
  #storage;
  #chain = Promise.resolve();

  constructor(storage) {
    this.#storage = storage;
  }

  next(tokenUrl) {
    const key = SEQ_PREFIX + tokenUrl.trim();
    const result = this.#chain.then(async () => {
      const stored = await this.#storage.get(key);
      const seq = (stored[key] ?? 0) + 1;
      await this.#storage.set({ [key]: seq });
      return seq;
    });
    this.#chain = result.catch(() => {});
    return result;
  }
}

/**
 * POST one caption. Retries once (with a new seq) on a network error or 5xx;
 * never on 4xx.
 * @returns {Promise<{ok: boolean, status: number, seq: number, code?: string, message?: string}>}
 */
export async function sendCaption({ tokenUrl, text, counter, fetchImpl = fetch, lang = "en-US" }) {
  const problem = checkTokenUrl(tokenUrl ?? "");
  if (problem) return { ok: false, status: 0, seq: 0, code: "bad_token_url", message: problem };

  let result;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const seq = await counter.next(tokenUrl);
    result = await postOnce(fetchImpl, captionUrl(tokenUrl, seq, lang), text, seq);
    if (result.ok || !result.retryable) break;
  }
  delete result.retryable;
  return result;
}

async function postOnce(fetchImpl, url, text, seq) {
  let res;
  try {
    res = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "text/plain" }, body: text });
  } catch {
    return { ok: false, status: 0, seq, code: "network", message: "Couldn't reach Zoom. Check your internet connection.", retryable: true };
  }
  if (res.ok) return { ok: true, status: res.status, seq };
  const detail = (await res.text().catch(() => "")).slice(0, 200);
  if (res.status === 403) return { ok: false, status: 403, seq, code: "forbidden", message: FORBIDDEN_TIP };
  if (res.status === 404) return { ok: false, status: 404, seq, code: "token_expired", message: EXPIRED_TIP };
  return {
    ok: false,
    status: res.status,
    seq,
    code: res.status >= 500 ? "zoom_server_error" : "rejected",
    message: `Zoom returned HTTP ${res.status}${detail ? `: ${detail}` : ""}`,
    retryable: res.status >= 500,
  };
}
