// Transcript of captions actually sent to Zoom, with .txt and .srt export.
// Pure logic: entries are plain objects so they can be stored as JSON.
//
// Entry: { text, sentAt (ISO string), seq, original?, confidence?, segmentId? }

export class Transcript {
  #entries;

  constructor(entries = []) {
    this.#entries = entries.map((e) => ({ ...e }));
  }

  get entries() {
    return this.#entries.map((e) => ({ ...e }));
  }

  get size() {
    return this.#entries.length;
  }

  add({ text, sentAt = new Date(), ...rest }) {
    const entry = { text, sentAt: new Date(sentAt).toISOString(), ...rest };
    this.#entries.push(entry);
    return { ...entry };
  }

  clear() {
    this.#entries = [];
  }

  toJSON() {
    return this.entries;
  }

  /** One caption per line, with local wall-clock time. */
  toTxt({ timeZone } = {}) {
    if (!this.#entries.length) return "";
    const first = new Date(this.#entries[0].sentAt);
    const dateFmt = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone });
    const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone });
    const lines = [`ASL Class Captions transcript, ${dateFmt.format(first)}`, ""];
    for (const e of this.#entries) lines.push(`[${timeFmt.format(new Date(e.sentAt))}] ${e.text}`);
    return lines.join("\n") + "\n";
  }

  /**
   * SubRip subtitles. Times are measured from `start` (default: the first
   * caption), so the file lines up with a recording started at that moment.
   * Each caption shows from when it was sent until the next one, for at most
   * a reading time based on its length (2 to 7 seconds).
   */
  toSrt({ start } = {}) {
    if (!this.#entries.length) return "";
    const t0 = new Date(start ?? this.#entries[0].sentAt).getTime();
    const times = this.#entries.map((e) => Math.max(0, new Date(e.sentAt).getTime() - t0));
    const blocks = this.#entries.map((e, i) => {
      const begin = times[i];
      let end = begin + readingTimeMs(e.text);
      if (i + 1 < times.length && times[i + 1] > begin) end = Math.min(end, times[i + 1]);
      return `${i + 1}\n${srtTime(begin)} --> ${srtTime(end)}\n${e.text}\n`;
    });
    return blocks.join("\n");
  }
}

export function readingTimeMs(text) {
  // About 15 characters per second, clamped to 2–7 s.
  return Math.min(7000, Math.max(2000, Math.round((text.length / 15) * 1000)));
}

export function srtTime(ms) {
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const milli = Math.floor(ms % 1000);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(milli, 3)}`;
}

/** File name like asl-captions-2026-12-19-1305.srt (local time). */
export function exportFileName(ext, date = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
  return `asl-captions-${stamp}.${ext}`;
}
