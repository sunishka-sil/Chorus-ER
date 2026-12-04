# ChorusER-Demo 

Two demos:

- **`index.html`**: the recorded replay (massive PE case synced to the video).
- **`live.html`**: the live demo. Three people speak on their own phones, and the transcript, EHR chart, flags and team summary update in real time on a shared display.

## Live demo: how it works

```
 phone (Team leader) ─┐  speech → text in the browser (Web Speech API)
 phone (Physician)  ──┼─► /api/relay  (Netlify Function + Netlify Blobs) ─► display polls every 0.6 s
 phone (Nurse)      ──┘                                                     │
                                                                            ▼
                                         /api/extract (Netlify Function → Claude API)
                                                                            │ chart changes as JSON
                                                                            ▼
                               display: transcript · EHR chart · code timers · flags · summary
                                                                            │
                                                     saved after every update to /api/relay (chart record)
```

- Each phone sends finished sentences, plus live partial words so the display shows people mid-sentence.
- The display batches new lines and asks Claude what changed: vitals, orders, meds given, code events, ED course, flags and summary. One call is in flight at a time, typically 1–2 s with the default fast model.
- Code timers (time in arrest, CPR cycle, time since epi) and the "epinephrine overdue" rule run locally, so they keep working even if the AI is slow.
- If Claude isn't configured or a call fails, a basic keyword parser charts vitals, drugs and code events instead, so the demo never stalls.
- The chart is saved per room and restored if the display reloads. You can see the raw record at `/api/relay?room=demo&chart=1`.

## Setup (once)

1. The site must deploy from this GitHub repo (Netlify → Add new site → Import from Git), not by drag-and-drop, so the functions in `netlify/functions` are built. Netlify Blobs needs no setup.
2. In Netlify → Site configuration → Environment variables, add **`ANTHROPIC_API_KEY`** (from console.anthropic.com).
   Optional: `CHORUS_MODEL` (live charting, default `claude-haiku-5-5`) and `CHORUS_DEBRIEF_MODEL` (end-of-case debrief, default `claude-sonnet-5-5`).
3. Redeploy.

## Running the demo

1. On the big screen open `https://<your-site>/live.html`, pick a room code (for example `demo`), then choose **Display**.
2. Each speaker scans their QR code on the display (or opens `live.html?room=demo&role=LEAD`, `…MD`, `…RN`) in **Chrome** (Android or laptop) or **Safari** (iPhone), and allows the microphone.
3. Press **Start case** (or just start talking; the clock starts on the first line).
4. Speakers **hold the mic button while talking** (best in a room, so one phone doesn't pick up the others' voices). "Tap on/off" mode is also available, and the space bar works as push-to-talk on laptops.
5. Each phone shows the 2-minute script with that person's lines highlighted. People can say anything; the script just guarantees a good run.
6. At the end press **Generate debrief**. **Reset** (click twice) clears the room for the next run.

Backup: if a phone or the Wi-Fi fails, type lines into the box under the transcript on the display (choose the speaker first).

Tips: rehearse once on the venue Wi-Fi; keep phones 30 cm or closer to each speaker's mouth; a cheap lapel mic per phone helps a lot.

## Local development

```
npm install
npx netlify dev        # serves the site and functions at http://localhost:8888
```
