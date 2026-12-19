# ASL Class Captions

**Be understood in ASL on Zoom when no interpreter is available: your signing becomes native Zoom closed captions.**

Zoom's captions only come from speech, so a Deaf person who signs gets no captions at all. Hearing people in the meeting who don't know ASL can't follow unless an interpreter is booked, and often none is. ASL Class Captions watches the signer's webcam, recognizes ASL with [Sign-Speak](https://docs.sign-speak.com)'s real-time API, and sends the sentences the signer approves to Zoom's closed-caption API. Everyone in the meeting sees them as normal Zoom CC. **Nobody else installs anything.**

The first use case is the online ASL class, often taught by Deaf teachers: the teacher signs, and hearing beginners who can't read ASL yet follow along in the captions. The same flow works in any Zoom meeting a Deaf signer leads: a team stand-up, a presentation, a parent–teacher meeting.

The signer stays in control of every word. No caption reaches anyone until the signer sends it, and every caption can be fixed or dropped first.

```
 webcam ─▶ Teacher panel (Chrome extension) ──WebRTC──▶ Sign-Speak IRIS 5 recognition
               │   live text, review queue  ◀──text────┘
               │
               └─ Enter (approve) ──▶ Zoom caption API ──▶ every student's CC
```

---

## Try it (judges)

You need Google Chrome 116 or later, a webcam, and a Zoom account that can host a meeting.

### 1. Install the extension

1. Download `asl-class-captions-extension-*.zip` from the GitHub release and unzip it, or clone this repo.
2. Open `chrome://extensions`, turn on **Developer mode** (top right), and click **Load unpacked**.
3. Choose the unzipped folder, or the repo's `extension/` folder.
4. Pin **ASL Class Captions** to the toolbar and click its icon. The teacher panel opens in its own tab.
5. Allow camera access.

### 2. Connect to Sign-Speak

Open **Settings** at the bottom of the panel and paste the **app token** from our submission notes. The backend URL is already filled in. Click **Save settings**.

### 3. Try it without Zoom (2 minutes)

You can try the whole flow before setting up Zoom. With no Zoom token the panel is in **preview mode**: sentences you send appear over your camera preview, the way students would see them in Zoom, and go into the transcript.

1. Click **Connect**, then **Start signing (Space)**.
2. Sign a sentence, then press **Space** again to finish it. It appears in the **Review queue**.
3. Press **Enter** to show it over your camera preview, or **Esc** to discard it.

### 4. Start the Zoom meeting in Chrome

The recommended setup runs Zoom in Chrome, next to the panel. Chrome shares one webcam with both tabs, so Zoom shows your video while the panel reads your signing. Nothing else needs installing, on Windows, Mac or Linux.

1. Once per account: in the Zoom web portal, go to **Settings → Meeting → Closed captioning**. Turn it on and allow the **API token for third-party closed captioning**.
2. Start your meeting at [app.zoom.us](https://app.zoom.us) in Chrome as the host.
3. Make sure Zoom's **automatic captions are off**. With them on, Zoom rejects captions from other services (HTTP 403).
4. Open **Captions**, set up a third-party captioning service, and **copy the API token**. Menu wording varies by Zoom version.
5. In the panel's **Captions go to** section, open **Connect a Zoom meeting**, paste the token, and click **Save token**. Then click **Send test caption**. It should appear as CC in the meeting.

Each new meeting needs a new token.

### 5. Teach

1. In the panel, pick your camera and click **Connect**. Wait for the status to say **Connected**.
2. Click **Float over Zoom**. A small window stays on top of Zoom with the live text, the next sentence, and buttons.
3. Press **Space** (or **Start signing**), sign a sentence, and press **Space** again (**Finish sentence**). The sentence goes into the review queue.
4. Press **Enter** to send it to Zoom, or **Esc** to discard it. To fix a sentence first, click it, edit it, and press Enter to save.
5. Students turn on captions in Zoom (**CC / Show captions**) and see your sentences.

---

## Controls

| Key | In the panel or floating window | From any app, including the Zoom desktop app |
|---|---|---|
| Start signing / finish the sentence | <kbd>Space</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>1</kbd> |
| Send the next sentence to Zoom | <kbd>Enter</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>2</kbd> |
| Discard the next sentence | <kbd>Esc</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>3</kbd> |

- On a Mac, the global shortcuts use the **Control** key, because Cmd+Shift+3/4/5 are the macOS screenshot keys.
- Shortcuts pause while you type in a text field.
- The global shortcuts need Chrome to be running, but not in front. If the panel shows one as "not set", click **Change shortcuts**, assign a key, and set its scope to **Global**. Chrome may not assign the suggested keys when the extension is reloaded or updated rather than freshly installed.
- The toolbar icon shows **REC** while recognition runs, otherwise the number of sentences waiting.

## Using the Zoom desktop app instead

The Zoom desktop app works too. The only catch is the camera: many webcams serve one app at a time, so Zoom shows no video while the panel has the camera. Your options:

| System | What to do |
|---|---|
| **Windows 11** | Settings → Bluetooth & devices → Cameras → your camera → Advanced camera settings → turn on **"Allow multiple apps to use camera at the same time"**. Microsoft built this setting with the Hard-of-Hearing community for sign language interpretation. |
| **Windows 10** | Install [OBS Studio](https://obsproject.com), add your webcam as a source, click **Start Virtual Camera**, and choose **OBS Virtual Camera** in both Zoom and the panel. |
| **macOS** | Usually works as is. If Zoom's video goes black, use OBS Virtual Camera as on Windows 10. |
| **Linux** | Use Zoom in Chrome (above). Or set up a shared virtual camera with `scripts/linux-shared-camera.sh`, which needs `v4l2loopback` and has setup steps in its header. |

---

## Why review-first

Sign recognition is good but not perfect. In our first test, the live text wavered between "I work as an age group" and "I work as an SSO" before it settled. A wrong caption put in front of a class is worse than a short delay. So the default is **review-first**: each recognized sentence waits in a queue, and nothing reaches students until the teacher presses Enter. The teacher can edit a sentence or drop it.

Finished results are split into one queue item per sentence (Sign-Speak's segments), so a misread fragment like "A, B." can be dropped without losing the sentences around it.

## Credits and cost

- Sign-Speak bills recognition by the seconds of video it recognizes. The panel only sends video for recognition between **Space** and **Space**, so nothing is billed between sentences.
- A red **● Recognition running m:ss** indicator, also shown in the tab title and as **REC** on the toolbar icon, makes it hard to forget recognition is on.
- Recognition **stops by itself** after 3 idle minutes. You can change the time in Settings.
- The header shows recognition minutes used this session.
- **Sign activity detection** (signing / idle indicator, automatic start and stop) is **off by default**, because it is billed per connected minute. You can turn it on in Settings.

## Accessibility and design

- One main button that changes with the state: **Connect**, then **Start signing**, then **Finish sentence**, colour-coded green and red. A yellow line above the live text always says what to do next, for example *Press Enter to send "Hello everyone!"*.
- The last caption appears over the camera preview, styled like Zoom CC, so the teacher sees what students see.
- A sentence with a low recognition score is flagged for a second look before sending.
- On a narrow window, such as half the screen beside Zoom, the panel becomes one column with the camera, live text and queue first.
- Every control works from the keyboard, with visible focus outlines (4 px yellow).
- Large, high-contrast text: live text is 40 px, queued sentences 28 px.
- All feedback is visual; no sound cues.
- Status, queue and errors are `aria-live` regions. The once-a-second timer is kept out of them so screen readers aren't flooded.
- Every button has an `aria-label`, and every field has a label. The end-to-end test checks both.

## Privacy and security

- The Sign-Speak secret key lives only in a Cloudflare Worker secret. The browser only ever gets **client secrets** (`s8k_cs_…`) that last 60 seconds and work for one session.
- Every request to the Worker needs the app token, and browsers may only call it from this extension's fixed ID. It accepts only a short allowlist of session options, so it can't be used to run other models.
- Video goes to Sign-Speak only while connected. Closing the panel tab hangs up.
- The extension stores its settings, the Zoom token, the caption counter and the transcript locally in `chrome.storage.local`. Nothing else is kept.
- Zoom captions are posted from the extension's service worker, only to Zoom caption hosts (`wmcc.zoom.us` or regional hosts such as `us04wmcc.zoom.us`).

## Transcript

Every caption sent to Zoom is listed with its time and kept until you clear it, even across a panel reload. **Export .txt** gives a timestamped transcript. **Export .srt** gives subtitles timed from the first caption, for a class recording.

---

## Troubleshooting

| What you see | What to do |
|---|---|
| *Zoom refused the caption (403)* | Turn off Zoom's automatic captions for the meeting, or copy a fresh API token. |
| *Zoom doesn't know this token (404)* | The meeting ended or restarted. Copy a fresh API token. |
| *Expected a Zoom API token URL…* | Paste the whole token URL Zoom copied. It starts with `https://` and a host ending in `wmcc.zoom.us`. |
| *The extension's background worker isn't responding* | Open `chrome://extensions`, click reload on ASL Class Captions, then close and reopen the panel tab. |
| *The app token is wrong* | Paste the app token from the submission notes in Settings. |
| *Sign-Speak credits are used up (402)* / *usage quota is reached (429)* | The demo account is out of credits. Contact us. |
| *Sign activity detection isn't enabled for this key* | Turn sign activity detection off in Settings. |
| Zoom shows no video | The panel has the camera. Use Zoom in Chrome, or see [Using the Zoom desktop app instead](#using-the-zoom-desktop-app-instead). |
| Enter / Esc / Space do nothing | Focus is in a text field. Click an empty part of the page, or use the global shortcuts. |
| Global shortcuts do nothing | Click **Change shortcuts** in the panel, assign the keys, and set them to **Global**. |
| Nothing recognized | Check the camera preview, the lighting, and that the status says **Connected**. The **Event log** at the bottom of the panel shows every message from Sign-Speak. |

---

## How it works

| Part | What it does |
|---|---|
| `extension/panel.*` | Teacher panel: camera, live text, review queue, transcript, settings. |
| `extension/lib/signspeak.js` | Sign-Speak WebRTC client. It mints a client secret, sends an SDP offer with the audio section before the video section (as Sign-Speak requires), and creates the `sign-speak-events` data channel. It hangs up with `DELETE`, and reconnects with a fresh secret after server errors (ICE restarts aren't supported). |
| `extension/lib/review-queue.js` | Review queue, and the splitter that turns each finished result into one item per sentence. |
| `extension/lib/zoom.js` | Zoom caption sender. It appends `&seq=N&lang=en-US` to the token URL without re-encoding it. `seq` always increases and is never reused: the last value is stored per token before each send. It retries once on network errors and 5xx, never on 403/404. |
| `extension/lib/transcript.js` | Transcript store with .txt and .srt export. |
| `extension/lib/float-window.js` | The floating window over Zoom (Document Picture-in-Picture). |
| `extension/background.js` | Service worker: opens the panel, sends captions to Zoom, forwards global shortcuts. |
| `backend/` | Cloudflare Worker: `POST /client-secret` mints Sign-Speak client secrets. |

Plain JavaScript with no build step, so the extension loads unpacked exactly as it is in the repo.

### Backend

```bash
cd backend
npm install
npx wrangler secret put SIGN_SPEAK_SECRET_KEY   # s8k_sk_… (never committed)
npx wrangler secret put APP_TOKEN               # e.g. the output of: openssl rand -hex 24
npx wrangler deploy
```

`ALLOWED_ORIGINS` in `wrangler.toml` holds the extension's fixed ID. The ID comes from the public `key` in `extension/manifest.json`. For local development, copy `.dev.vars.example` to `.dev.vars` and run `npm run dev`.

Check a deployment with `scripts/test-client-secret.sh`, and check which models your key can use with `scripts/list-models.sh`. Test a Zoom token with `scripts/test-zoom-caption.sh <seq> "<text>"`.

### Tests

No test calls Sign-Speak or Zoom, so they use no credits.

```bash
npm test                      # unit tests (node --test): seq counter, Zoom sender, queue, splitter, SRT/TXT, backend, WebRTC client
node scripts/e2e-panel.mjs    # drives the real panel in headless Chrome with Sign-Speak faked and Zoom intercepted
```

The end-to-end script exercises:
- Connect, then Space to sign and Space again to finish the sentence.
- Enter to send, Esc to discard, and editing a sentence.
- seq numbers after a reload, and the 403 tip.
- The idle auto-stop, global shortcuts, the floating window and the badge.
- Transcript export.
- Accessibility basics.

### Package

`scripts/package-extension.sh` writes `dist/asl-class-captions-extension-<version>.zip` for a release.

## Known limitations

- **Accuracy:** recognition improves when the teacher faces the camera in good light. Fingerspelled names come through less reliably than signs.
- **Sentence boundaries:** you press Space after each sentence. Sign-Speak's continuous mode (a preview, under Settings) finishes sentences while you keep signing, but it bills for the whole time recognition runs.
- **English only:** captions are sent as `en-US`.
- **Cost:** recognition needs Sign-Speak credits, provided by the backend for judging.

## Built with

- [Sign-Speak real-time API](https://docs.sign-speak.com/guides/realtime.md): IRIS 5 sign recognition over WebRTC.
- Zoom's third-party closed captioning API (the per-meeting caption API token).
- Chrome Manifest V3, Document Picture-in-Picture, Cloudflare Workers.
