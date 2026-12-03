// Chorus extraction: turns new transcript lines into chart updates (and, at the end, a debrief)
// by calling the Claude API. Set ANTHROPIC_API_KEY in Netlify > Site configuration > Environment variables.
// Optional: CHORUS_MODEL (live extraction, default claude-haiku-5-5 for speed)
//           CHORUS_DEBRIEF_MODEL (end-of-case debrief, default claude-sonnet-5-5)
//   POST /api/extract {mode:"extract", state, recent:[...], lines:[{who,t,text}]} -> {data}
//   POST /api/extract {mode:"debrief", state, transcript:[...]}                   -> {data}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const TEAM = `Three people wear Chorus wearables in an emergency department resuscitation bay:
- LEAD: team leader (attending physician). Directs the team and gives most orders.
- MD: physician / proceduralist (does the echo, airway, procedures; may recommend treatments).
- RN: nurse lead (gives triage handoff, reads vitals, gives drugs, keeps time, confirms tasks).
Speech-to-text is imperfect: fix obvious recognition errors (e.g. "epi" heard as "EP", "TNK" as "TNT", "norepi" as "nor epi") but never invent facts.`;

const EXTRACT_SYS = `You are Chorus, an ambient clinical scribe that writes a live ED chart from team speech.
${TEAM}

You receive the current chart state, the recent transcript for context, and NEW lines (numbered from 0).
Return ONLY a JSON object with the chart changes caused by the NEW lines. Omit keys with nothing new.
{
 "patient": {"name": str, "age": str, "sex": str, "weight": str, "cc": str},
 "vitals": [{"at": n, "hr": num, "bp": "sys/dia", "spo2": num, "o2": "room air|NRB|...", "rr": num, "etco2": num, "rhythm": str, "temp": str}],
 "orders": [{"at": n, "key": "short-stable-id", "name": str, "status": "ordered|in progress|done|cancelled", "by": "LEAD|MD|RN"}],
 "meds": [{"at": n, "drug": str, "dose": str, "route": str, "kind": "bolus|infusion start|infusion change", "by": "LEAD|MD|RN"}],
 "code": [{"at": n, "event": "arrest|cpr|pulse_check|rosc|shock|intubated"}],
 "course": [{"at": n, "text": "one concise ED-course sentence"}],
 "flags": [{"at": n, "level": "high|med|low", "title": "short", "detail": "one sentence: what and why it matters"}],
 "dx": "working diagnosis", "status": "short current state, e.g. 'Cardiac arrest: PEA, CPR in progress'",
 "summary": "2-3 sentence team summary: who the patient is, what is happening, what has been done, what is next"
}
Rules:
- "at" is the index of the NEW line the item came from.
- Record only what was said. Never invent numbers, doses, names or results.
- An instruction to do something is an order. A drug goes in "meds" only when someone confirms it was given, started or changed; then also set its order to "done" using the same key. Re-use keys from the state when updating an order.
- Vitals: one row per spoken set of numbers. Leave out fields that were not spoken.
- Flags are what a charge nurse or quality reviewer would want surfaced, and only when supported by the transcript:
  missing information needed for a weight-based dose; an order given but never confirmed (closed-loop communication), only once later lines show no confirmation;
  ACLS timing (epinephrine every 3-5 min, pulse/rhythm checks every 2 min); untreated hypotension or hypoxia; contradictions between people; safety risks.
  Do not repeat a flag that is already in the state.
- Include "summary" and "status" whenever the clinical picture changed.
- Output JSON only, no prose.`;

const DEBRIEF_SYS = `You are Chorus, writing a post-case team debrief for an ED resuscitation from its live transcript and chart.
${TEAM}
Return ONLY JSON:
{
 "headline": "one sentence on what happened and the outcome",
 "timeline": [{"t": "mm:ss", "text": str}],
 "went_well": [str], "improve": [str],
 "protocol": [{"item": str, "status": "met|missed|unclear", "detail": str}],
 "handoff": "ICU handoff in SBAR form, 4 short lines labelled S:, B:, A:, R:"
}
Be specific and kind, cite times, and use only facts from the transcript and chart. 6-10 timeline items, 2-4 items per list.`;

function parseJSON(text) {
  const t = String(text || "").trim();
  const tries = [t, (t.match(/```(?:json)?\s*([\s\S]*?)```/) || [])[1], t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)];
  for (const s of tries) {
    if (!s) continue;
    try {
      const v = JSON.parse(s);
      if (v && typeof v === "object") return v;
    } catch {}
  }
  return null;
}

const clip = (v, n) => JSON.stringify(v ?? null).slice(0, n);

export default async (req) => {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return json({ error: "no_key" }, 503);
  const b = await req.json().catch(() => null);
  if (!b) return json({ error: "bad_json" }, 400);

  const debrief = b.mode === "debrief";
  const user = debrief
    ? `CHART STATE:\n${clip(b.state, 20000)}\n\nFULL TRANSCRIPT (mm:ss WHO: text):\n${(b.transcript || []).slice(0, 400).map((l) => `${l.t} ${l.who}: ${l.text}`).join("\n").slice(0, 40000)}`
    : `CHART STATE:\n${clip(b.state, 12000)}\n\nRECENT TRANSCRIPT (context only):\n${(b.recent || []).slice(-12).map((l) => `${l.t} ${l.who}: ${l.text}`).join("\n").slice(0, 6000)}\n\nNEW LINES:\n${(b.lines || []).slice(0, 20).map((l, i) => `[${i}] ${l.t} ${l.who}: ${l.text}`).join("\n").slice(0, 6000)}`;

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: debrief ? process.env.CHORUS_DEBRIEF_MODEL || "claude-sonnet-5-5" : process.env.CHORUS_MODEL || "claude-haiku-5-5",
      max_tokens: debrief ? 2500 : 1500,
      system: debrief ? DEBRIEF_SYS : EXTRACT_SYS,
      messages: [{ role: "user", content: user }],
    }),
  }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));

  if (!r.ok) return json({ error: "upstream", status: r.status, detail: (await r.text()).slice(0, 400) }, 502);
  const j = await r.json();
  const text = (j.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
  const data = parseJSON(text);
  if (!data) return json({ error: "bad_model_json", text: text.slice(0, 500) }, 502);
  return json({ data });
};

export const config = { path: "/api/extract" };
