// A small always-on-top window (Document Picture-in-Picture) that floats over
// Zoom, so the teacher can see live text and the next sentence and act on it
// without switching to the panel tab.
// https://developer.chrome.com/docs/web-platform/document-picture-in-picture
//
//   const float = new FloatWindow({ onAction, onKeydown, onClose });
//   await float.open();      // must run inside a click handler (user gesture)
//   float.render(state);     // call whenever the panel's state changes
//
// onAction receives "toggle", "send" or "discard".

const TEMPLATE = `
  <div class="float-top">
    <span id="f-status" class="pill" role="status" aria-live="polite"></span>
    <span id="f-rec" class="pill"><span id="f-rec-label" role="status" aria-live="polite"></span><span id="f-rec-time"></span></span>
  </div>
  <p id="f-partial" class="f-partial" aria-label="Live recognized text"></p>
  <div class="f-next" aria-live="polite">
    <span class="badge">Next</span>
    <span id="f-next-text"></span>
    <span id="f-more" class="meta"></span>
  </div>
  <div class="buttons">
    <button id="f-toggle" type="button" class="go"></button>
    <button id="f-send" type="button" class="primary" aria-label="Send the next sentence (Enter)">Send (Enter)</button>
    <button id="f-discard" type="button" class="secondary" aria-label="Discard the next sentence (Esc)">Discard (Esc)</button>
  </div>
  <p id="f-zoom" class="zoom-status" role="status" aria-live="polite"></p>
`;

export class FloatWindow {
  #win = null;
  #opts;

  constructor({ onAction, onKeydown, onClose = () => {} }) {
    this.#opts = { onAction, onKeydown, onClose };
  }

  static get supported() {
    return "documentPictureInPicture" in globalThis;
  }

  get isOpen() {
    return this.#win !== null;
  }

  async open() {
    if (this.#win) return;
    const win = await documentPictureInPicture.requestWindow({ width: 480, height: 330 });
    copyStyles(document, win.document);
    win.document.title = "ASL Class Captions";
    win.document.documentElement.lang = "en";
    win.document.body.classList.add("float");
    win.document.body.innerHTML = TEMPLATE;

    const $ = (id) => win.document.getElementById(id);
    $("f-toggle").addEventListener("click", () => this.#opts.onAction("toggle"));
    $("f-send").addEventListener("click", () => this.#opts.onAction("send"));
    $("f-discard").addEventListener("click", () => this.#opts.onAction("discard"));
    win.document.addEventListener("keydown", this.#opts.onKeydown);
    // Same as the panel: after a mouse click, release focus so keys keep working.
    win.document.addEventListener("click", (e) => {
      if (e.detail > 0) e.target.closest?.("button")?.blur();
    });
    win.addEventListener("pagehide", () => {
      this.#win = null;
      this.#opts.onClose();
    });
    this.#win = win;
  }

  close() {
    this.#win?.close();
  }

  /**
   * @param {object} s
   * @param {{text: string, tone: string}} s.status   connection status
   * @param {boolean} s.connected   session admitted (start/stop possible)
   * @param {string|null} s.runningFor   "m:ss" while recognizing, else null
   * @param {string} s.partial   live text
   * @param {string|null} s.next   next sentence in the queue
   * @param {number} s.waiting   sentences in the queue
   * @param {boolean} s.sending
   * @param {{text: string, tone: string}} s.zoom   last Zoom result
   */
  render(s) {
    if (!this.#win) return;
    const $ = (id) => this.#win.document.getElementById(id);
    const set = (el, text) => {
      if (el.textContent !== text) el.textContent = text; // avoid re-announcing
    };

    set($("f-status"), s.status.text);
    $("f-status").dataset.tone = s.status.tone;

    set($("f-rec-label"), s.runningFor ? "● Recognizing" : "Recognition off");
    set($("f-rec-time"), s.runningFor ? ` ${s.runningFor}` : "");
    $("f-rec").dataset.tone = s.runningFor ? "live" : "";

    set($("f-partial"), s.partial);
    set($("f-next-text"), s.next ?? "No sentences waiting");
    set($("f-more"), s.waiting > 1 ? `+${s.waiting - 1} more` : "");

    const toggle = $("f-toggle");
    set(toggle, s.runningFor ? "Finish (Space)" : "Start signing (Space)");
    toggle.setAttribute("aria-label", s.runningFor ? "Stop recognition and finish the sentence (Space)" : "Start recognition (Space)");
    toggle.disabled = !s.connected;
    toggle.className = s.runningFor ? "stop" : "go";
    $("f-send").disabled = s.sending || !s.next;
    $("f-discard").disabled = s.sending || !s.next;

    set($("f-zoom"), s.zoom.text);
    $("f-zoom").dataset.tone = s.zoom.tone;
  }
}

/** One-time copy of the panel's styles into the floating window. */
function copyStyles(from, to) {
  for (const sheet of from.styleSheets) {
    try {
      const style = to.createElement("style");
      style.textContent = [...sheet.cssRules].map((r) => r.cssText).join("\n");
      to.head.append(style);
    } catch {
      const link = to.createElement("link");
      link.rel = "stylesheet";
      link.href = sheet.href;
      to.head.append(link);
    }
  }
}
