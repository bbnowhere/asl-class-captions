# ASL Class Captions

**Teach ASL on Zoom without stopping to type: your signing becomes native Zoom closed captions.**

A Chrome extension that recognizes ASL from your webcam with [Sign-Speak](https://docs.sign-speak.com)'s IRIS 5 real-time API. You approve each sentence, and it appears for everyone in the Zoom meeting as normal Zoom CC. **Nobody else installs anything.**

[Try it](#try-it-judges) · [Demo video](#8-demo-video) · [How it works](#4-how-it-works) · [Sign-Speak integration](#5-sign-speak-api-integration)

---

## 1. Problem statement

I teach ASL to hearing students over Zoom. Two parts of every class still depend on typing:

- **The introduction.** New students don't know any ASL yet. Welcoming them, explaining how the class works and what we will cover all has to be typed into the chat, because they can't follow it signed.
- **Thorough explanations.** When something needs to be explained in depth during class, such as grammar, a sign's meaning in context, or a cultural point, the students' vocabulary isn't big enough yet. So I stop signing and type.

Typing breaks the class. My hands leave the camera, the students wait and read a chat window instead of watching me, and long explanations get cut short because typing them is slow. The other option, an interpreter, has to be booked and paid for every class.

Zoom can't help: its captions only come from speech, so when a teacher signs, Zoom shows **nothing**.

## 2. Why Deaf teachers and hearing students need this

**For the teacher.** With ASL Class Captions I sign the introduction and the explanations, and the class reads them as Zoom captions. I don't stop to type and I stay on camera, in ASL, for the whole class. This matters most to Deaf teachers, who teach many online ASL classes and for whom ASL is their own language, but it helps any teacher who wants to keep the class in ASL.

**For hearing students.** They can follow every sentence from the very first lesson, instead of waiting for the chat. They keep watching the signing while they read, so they connect each sign to its English meaning as it happens, which is exactly what they came to learn. They need nothing but Zoom's own CC button.

**The teacher controls every word.** Sign recognition is good but not perfect. A wrong caption in front of a class is worse than a short pause, so every sentence waits for the teacher's approval and can be fixed or dropped first. The teacher, not the AI, decides what the class reads.

**Beyond the classroom.** The same flow works in any Zoom meeting a Deaf signer leads: a team stand-up, a presentation, a parent–teacher meeting.

## 3. Proposed innovation

- **Sign language into native Zoom captions.** Signing becomes real Zoom CC, posted through Zoom's own third-party captioning API. Everyone sees captions the way they already do, with no app, bot or extension on their side.
- **Review-first live captioning.** Each recognized result is split into sentences. You approve a sentence with **Enter**, drop it with **Esc**, or click it to fix it. The yellow next-step line always says what to do, and sentences with a low recognition score are flagged.
- **Captions carry the signer's name.** Zoom shows third-party captions under a generic captioner label, so the class can't tell who signed them. Set *Your name on captions* and each caption reads **"Alok: Hello everyone!"**. The signer's identity stays with their words, with no change needed from Zoom.
- **Works without leaving Zoom.** A floating window stays on top of Zoom with the live text and the next sentence. Global keyboard shortcuts start, finish, send and discard while Zoom is in front.
- **Fair to people with limited credits.** Recognition runs only between two presses of Space. A visible timer, a toolbar badge and an idle auto-stop make it hard to leave recognition running by mistake.
- **Nothing extra to install.** Run Zoom in Chrome next to the panel, and one webcam serves both. A preview mode lets anyone try the whole flow without a Zoom meeting.

## 4. How it works

```
 Signer's webcam
      │
      ▼
 ┌──────────────────────────────┐   WebRTC (video + data channel)   ┌──────────────────────────────┐
 │ Signer panel                 │ ───────────────────────────────▶  │ Sign-Speak real-time API     │
 │ (Chrome extension)           │ ◀───────────────────────────────  │ IRIS 5 sign recognition      │
 │  live text · review queue    │   live text, finished sentences   └──────────────────────────────┘
 │  floating window over Zoom   │
 └──────────────┬───────────────┘   short-lived client secret
                │   ▲ ─────────────────────────── Cloudflare Worker (holds the Sign-Speak key)
   Enter        │
   (approve)    ▼
 Zoom closed-caption API (meeting's caption token) ──▶ every participant's CC
```

1. **Connect.** The extension asks our Cloudflare Worker for a client secret. The Worker holds the Sign-Speak key and mints a secret that lasts 60 seconds and works for one session. The extension then opens a WebRTC call to Sign-Speak.
2. **Sign.** Press **Space** and sign. Live text appears in large type as IRIS recognizes it. Press **Space** again to finish.
3. **Review.** The finished result is split into sentences in the review queue. Fix or drop any of them.
4. **Send.** **Enter** posts the next sentence to the meeting's Zoom caption token. Everyone sees it as Zoom CC, and it goes into the transcript.
5. **Export.** Save the transcript as `.txt`, or as `.srt` subtitles for the class recording.

## 5. Sign-Speak API integration

ASL Class Captions uses Sign-Speak's **real-time API over WebRTC** with **IRIS 5**.

| Step | Sign-Speak API | Where |
|---|---|---|
| Mint a client secret | `POST /v1/realtime/client_secrets` with `modalities: ["slr"]`, final model **`iris.5.glance`**, interim model **`iris.5.glimpse`** at 2 Hz, 15 fps. The secret lasts 60 seconds. | `backend/src/index.js`, `backend/src/session-config.js` |
| Start the call | `POST /v1/realtime/calls` with the SDP offer (`application/sdp`): the audio section goes before the video section, and the `sign-speak-events` data channel is created before the offer. | `extension/lib/signspeak.js` |
| Hang up | `DELETE` on the call URL from the `Location` header. After a fatal error, reconnect with a fresh secret (ICE restarts aren't supported). | `extension/lib/signspeak.js` |
| Start / finish a sentence | `slr.start` / `slr.stop` on the data channel, each with a unique `event_id`. | Space, the main button, or Ctrl+Shift+1 |

How server events drive the interface:

| Server event | In the panel |
|---|---|
| `session.created` / `session.waiting` / `session.admitted` / `session.ended` | Connection status, including the queue position |
| `slr.started` / `slr.stopped` | The "Recognition running" indicator, its timer, and the REC badge |
| `slr.transcript.delta` | Large live text while you sign |
| `slr.transcript.done` | Split by `segments` into one review-queue item per sentence; low `confidence` is flagged |
| `usage.update` | Recognition minutes used |
| `sign_activity_detection.activity` | Signing / idle indicator (opt-in) |
| `error` | A plain-language message; fatal errors trigger a reconnect, except quota and credit errors |

- **Opt-in previews:** sign activity detection with autotrigger, and continuous recognition, are allowlisted options in Settings. They are off by default, because they bill more.
- **Keys stay server-side:** the Sign-Speak secret key never reaches the browser. The browser only ever sees `s8k_cs_` client secrets.

## 6. Technology stack

| Layer | Technology |
|---|---|
| Sign recognition | Sign-Speak real-time API, IRIS 5 (`iris.5.glance` final, `iris.5.glimpse` interim) |
| Captions output | Zoom third-party closed-captioning API (per-meeting caption token) |
| Browser extension | Chrome Manifest V3, plain JavaScript ES modules with no build step, so it loads unpacked straight from the repo |
| Media | WebRTC: `RTCPeerConnection`, an `RTCDataChannel` for events, `getUserMedia` for the camera |
| Working over Zoom | Document Picture-in-Picture (floating window), `chrome.commands` global shortcuts, toolbar badge |
| Storage | `chrome.storage.local`: settings, the caption counter per token, the transcript |
| Backend | Cloudflare Workers (Wrangler), with Worker secrets for the Sign-Speak key and the app token |
| Tests | Node's built-in test runner (`node --test`), and an end-to-end test that drives headless Chrome through the DevTools Protocol |
| Optional | `ffmpeg` + `v4l2loopback` to share one webcam with the Zoom desktop app on Linux |

## 7. Accessibility impact

**For Deaf signers:**
- **Understood in your own language:** you sign in ASL, and the meeting reads English captions, with no typing.
- **Your words, approved by you:** nothing appears under your name until you send it.
- **Your name on your words:** captions can start with your name, so everyone knows who is signing, not just "Captioner".
- **Your own record:** every sentence you sent is in the transcript, ready to export as `.txt` or `.srt`.
- **Visual only:** no feature depends on sound, and there are no sound cues.
- **Stay in the meeting:** the floating window and global shortcuts work over Zoom, so you keep your eyes on the class.

**For everyone else in the meeting:**
- **Nothing to install or learn:** captions arrive as normal Zoom CC, in each person's own caption settings.

**Accessible by design:**
- **Keyboard:** every control works from the keyboard, with visible 4 px yellow focus outlines. Space, Enter and Esc drive the whole flow, and shortcuts pause while you type in a field.
- **Readable text:** live text is 40 px, queued sentences 28 px, and every colour pairing is high contrast. Colour always has a text label too: Start signing, Finish sentence, Send.
- **Clear next step:** one main button changes with the state, and a next-step line always says what to do now.
- **The caption students see:** the last caption is overlaid on your camera preview, styled like Zoom CC.
- **Screen readers:** status, the queue and errors are `aria-live` regions. The once-a-second timer is kept out of them so screen readers aren't flooded. Every button has an `aria-label` and every field a label; the end-to-end test checks this.
- **Narrow windows:** with the panel at half the screen beside Zoom, it becomes one column with the camera, live text and queue first.

## 8. Demo video

**▶ Demo video:** *(link added before submission)*

The video shows a Zoom class captioned live:
1. Zoom's own captions staying empty while the teacher signs.
2. Signing, then the review queue, then Enter, then the caption on a student's screen.
3. A recognition mistake fixed before anyone sees it.
4. Control from inside Zoom with the floating window and the global shortcuts.

---

## Try it (judges)

You need Google Chrome 116 or later and a webcam. A Zoom account that can host a meeting is optional: preview mode works without one.

### 1. Install the extension

1. Download `asl-class-captions-extension-*.zip` from the [latest release](https://github.com/bbnowhere/asl-class-captions/releases/latest) and unzip it, or clone this repo.
2. Open `chrome://extensions`, turn on **Developer mode** (top right), and click **Load unpacked**.
3. Choose the unzipped folder, or the repo's `extension/` folder.
4. Pin **ASL Class Captions** to the toolbar and click its icon. The panel opens in its own tab.
5. Allow camera access.

### 2. Connect to Sign-Speak

Open **Settings** at the bottom of the panel and paste the **app token** from our submission notes. The backend URL is already filled in. Click **Save settings**.

### 3. Try it without Zoom (2 minutes)

With no Zoom token, the panel is in **preview mode**: sentences you send appear over your camera preview, the way they'd look in Zoom, and go into the transcript.

1. Click **Connect**, then **Start signing (Space)**.
2. Sign a sentence, then press **Space** again to finish it. It appears in the **Review queue**.
3. Press **Enter** to show it over your camera preview, or **Esc** to discard it.

### 4. Caption a Zoom meeting

The recommended setup runs Zoom in Chrome, next to the panel. Chrome shares one webcam with both tabs, so Zoom shows your video while the panel reads your signing. This works on Windows, Mac and Linux.

1. **Once per account:** in the Zoom web portal, go to **Settings → Meeting → Closed captioning**. Turn it on and allow the **API token for third-party closed captioning**.
2. **Start the meeting** at [app.zoom.us](https://app.zoom.us) in Chrome. Make sure Zoom's **automatic captions are off**, or Zoom rejects outside captions (HTTP 403).
3. **Copy the token:** the host opens **Captions**, sets up a third-party captioning service, and **copies the API token**. Menu wording varies by Zoom version.
4. **Paste it into the panel:** in **Captions go to**, open **Connect a Zoom meeting**, paste the token, and click **Save token**. Optionally type **Your name on captions**. Then click **Send test caption**; it should appear as CC in the meeting.
5. **Sign:** click **Float over Zoom**. Press **Space**, sign, press **Space**, then **Enter**. Participants turn on **CC / Show captions** in Zoom.

Each new meeting needs a new token.

## Controls

| Action | In the panel or floating window | From any app, including the Zoom desktop app |
|---|---|---|
| Start signing / finish the sentence | <kbd>Space</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>1</kbd> |
| Send the next sentence | <kbd>Enter</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>2</kbd> |
| Discard the next sentence | <kbd>Esc</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>3</kbd> |

- **Mac:** the global shortcuts use the **Control** key, because Cmd+Shift+3/4/5 are the macOS screenshot keys.
- **Global shortcuts** need Chrome to be running, but not in front. If the panel shows one as "not set", open **Keyboard shortcuts**, click **Change shortcuts**, assign a key, and set its scope to **Global**. Chrome may not assign the suggested keys after a reload or update.
- **Toolbar badge:** the icon shows **REC** while recognition runs, otherwise the number of sentences waiting.

## Using the Zoom desktop app

The Zoom desktop app works too. The only catch is the camera: many webcams serve one app at a time.

| System | What to do |
|---|---|
| **Windows 11** | Settings → Bluetooth & devices → Cameras → your camera → Advanced camera settings → turn on **"Allow multiple apps to use camera at the same time"**. Microsoft built this setting with the Hard-of-Hearing community for sign language interpretation. |
| **Windows 10** | Install [OBS Studio](https://obsproject.com), add your webcam as a source, click **Start Virtual Camera**, and choose **OBS Virtual Camera** in both Zoom and the panel. |
| **macOS** | Usually works as is. If Zoom's video goes black, use OBS Virtual Camera as on Windows 10. |
| **Linux** | Use Zoom in Chrome. Or share the webcam with `scripts/linux-shared-camera.sh`, which needs `v4l2loopback`; setup steps are in the script's header. |

## Credits and cost

- **Billing:** Sign-Speak bills recognition by the seconds of video it recognizes. The panel only sends video for recognition between the two Space presses, so nothing is billed between sentences.
- **Hard to forget:** a red **● Recognition running m:ss** indicator, also in the tab title, and a **REC** badge on the toolbar show when it's on.
- **Idle auto-stop:** recognition stops by itself after 3 idle minutes. You can change this in Settings.
- **Opt-in extras:** sign activity detection and continuous recognition are off by default, because they bill more.

## Privacy and security

- **The Sign-Speak key:** it lives only in a Cloudflare Worker secret. The browser gets client secrets that last 60 seconds and work for one session.
- **The Worker:** every request needs the app token, and browsers may only call it from this extension's fixed ID. It accepts only a short allowlist of session options.
- **Video:** it goes to Sign-Speak only while connected. Closing the panel tab hangs up.
- **Local storage:** settings, the Zoom token, the caption counter and the transcript are kept locally in `chrome.storage.local`. Nothing else is stored.
- **Captions:** they are posted only to Zoom caption hosts (`wmcc.zoom.us`, or regional hosts such as `us04wmcc.zoom.us`).

## Troubleshooting

| What you see | What to do |
|---|---|
| *Zoom refused the caption (403)* | Turn off Zoom's automatic captions for the meeting, or copy a fresh API token. |
| *Zoom doesn't know this token (404)* | The meeting ended or restarted. Copy a fresh API token. |
| *Expected a Zoom API token URL…* | Paste the whole token URL Zoom copied. Its host ends in `wmcc.zoom.us`. |
| *The extension's background worker isn't responding* | Open `chrome://extensions`, click reload on ASL Class Captions, then close and reopen the panel tab. |
| *The app token is wrong* | Paste the app token from the submission notes in Settings. |
| *Sign-Speak credits are used up (402)* / *usage quota is reached (429)* | The demo account is out of credits. Contact us. |
| Zoom shows no video | The panel has the camera. Use Zoom in Chrome, or see [Using the Zoom desktop app](#using-the-zoom-desktop-app). |
| Space / Enter / Esc do nothing | Focus is in a text field. Click an empty part of the page, or use the global shortcuts. |
| Nothing recognized | Check the camera preview and the lighting, and that the status says **Connected**. The **Event log** at the bottom of the panel shows every message from Sign-Speak. |

## Development

| Part | What it does |
|---|---|
| `extension/panel.*` | Panel: camera, live text, review queue, transcript, settings. |
| `extension/lib/signspeak.js` | Sign-Speak WebRTC client (event emitter: `status`, `partial`, `final`, `activity`, `usage`, `error`). |
| `extension/lib/review-queue.js` | Review queue, and the splitter that turns finished results into one item per sentence. |
| `extension/lib/zoom.js` | Zoom caption sender. It appends `&seq=N&lang=en-US` without re-encoding the token. `seq` always increases and is stored per token before each send. It retries once on network errors and 5xx, never on 403/404. |
| `extension/lib/caption-text.js` | Builds the caption text, with the signer's name in front when one is set. |
| `extension/lib/transcript.js` | Transcript store with `.txt` and `.srt` export. |
| `extension/lib/float-window.js` | The floating window over Zoom (Document Picture-in-Picture). |
| `extension/background.js` | Service worker: opens the panel, sends captions to Zoom, forwards global shortcuts. |
| `backend/` | Cloudflare Worker: `POST /client-secret`. |

### Backend

```bash
cd backend
npm install
npx wrangler secret put SIGN_SPEAK_SECRET_KEY   # s8k_sk_… (never committed)
npx wrangler secret put APP_TOKEN               # e.g. the output of: openssl rand -hex 24
npx wrangler deploy
```

- **Allowed origin:** `ALLOWED_ORIGINS` in `wrangler.toml` holds the extension's fixed ID, which comes from the public `key` in `extension/manifest.json`.
- **Local development:** copy `.dev.vars.example` to `.dev.vars` and run `npm run dev`.
- **Checks:**
  - `scripts/test-client-secret.sh` checks a deployment.
  - `scripts/list-models.sh` lists the models your key can use.
  - `scripts/test-zoom-caption.sh <seq> "<text>"` tests a Zoom token.

### Tests

No test calls Sign-Speak or Zoom, so they use no credits.

```bash
npm test                      # 51 unit tests: Worker, WebRTC client, Zoom sender, seq counter, queue, splitter, caption name, SRT/TXT
node scripts/e2e-panel.mjs    # the real extension in headless Chrome, with Sign-Speak faked and Zoom intercepted
```

The end-to-end test covers:
- Connect, then Space to start and Space to finish a sentence.
- Enter to send, Esc to discard, and editing a sentence.
- seq numbers after a reload, and 403 handling.
- The signer's name on captions, sent to Zoom and kept after a reload.
- The idle auto-stop, global shortcuts, the floating window and the badge.
- Preview mode and transcript export.
- Accessibility checks.

### Package

`scripts/package-extension.sh` writes `dist/asl-class-captions-extension-<version>.zip` for a release.

## Known limitations

- **Accuracy:** recognition is best facing the camera in good light. Fingerspelled names come through less reliably than signs, which is one reason sentences are reviewed before sending.
- **Sentence boundaries:** you press Space to finish each sentence. Sign-Speak's continuous mode, a preview under Settings, finishes sentences while you keep signing, but it bills for the whole time recognition runs.
- **Caption label:** Zoom still shows its generic captioner label next to third-party captions. The name in front of each caption works around this; only Zoom can change the label itself.
- **Languages:** ASL in, English captions (`en-US`) out.
- **Credits:** recognition needs Sign-Speak credits. For judging they come from our backend.
