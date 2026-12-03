// Chorus live relay: speaker devices post transcript lines and live (partial) speech;
// the display polls for new lines. Storage is Netlify Blobs, so no third-party service is needed.
//   POST /api/relay {type:"line", room, role, id, text}
//   POST /api/relay {type:"partial"|"ping", room, role, text, listening}
//   POST /api/relay {type:"reset", room}
//   GET  /api/relay?room=demo&since=<server ms>  -> {lines, live, now}
//   POST /api/relay {type:"chart", room, chart}  saves the chart record (the demo's EHR store)
//   GET  /api/relay?room=demo&chart=1            -> the saved chart record as JSON
import { getStore } from "@netlify/blobs";

const ROLES = ["LEAD", "MD", "RN"];
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
const roomOf = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 24) || "demo";
const lineTs = (key) => Number(key.split("/")[2].split("-")[0]) || 0;

export default async (req) => {
  const store = getStore({ name: "chorus-live", consistency: "strong" });
  const url = new URL(req.url);

  if (req.method === "GET" && url.searchParams.get("chart")) {
    // The saved chart record for a room (the demo's "EHR database").
    const room = roomOf(url.searchParams.get("room"));
    const chart = await store.get(`${room}/chart`, { type: "json" });
    return chart ? json(chart) : json({ error: "no_chart" }, 404);
  }

  if (req.method === "GET") {
    const room = roomOf(url.searchParams.get("room"));
    const since = Number(url.searchParams.get("since") || 0);
    const { blobs } = await store.list({ prefix: `${room}/l/` });
    const keys = blobs.map((b) => b.key).filter((k) => lineTs(k) > since).sort().slice(0, 60);
    const lines = (await Promise.all(keys.map((k) => store.get(k, { type: "json" })))).filter(Boolean);
    const live = {};
    await Promise.all(
      ROLES.map(async (r) => {
        live[r] = await store.get(`${room}/p/${r}`, { type: "json" });
      })
    );
    return json({ lines, live, now: Date.now() });
  }

  if (req.method !== "POST") return json({ error: "method" }, 405);
  const b = await req.json().catch(() => null);
  if (!b) return json({ error: "bad_json" }, 400);
  const room = roomOf(b.room);

  if (b.type === "reset") {
    const { blobs } = await store.list({ prefix: `${room}/` });
    await Promise.all(blobs.map((x) => store.delete(x.key)));
    return json({ ok: true });
  }

  if (b.type === "chart") {
    const body = JSON.stringify(b.chart || null);
    if (body.length > 400000) return json({ error: "too_large" }, 413);
    const record = { room, savedAt: new Date().toISOString(), ...(b.chart || {}) };
    await store.setJSON(`${room}/chart`, record);
    return json({ ok: true, savedAt: record.savedAt });
  }

  const role = ROLES.includes(b.role) ? b.role : null;
  if (!role) return json({ error: "role" }, 400);
  const ts = Date.now();

  if (b.type === "line") {
    const text = String(b.text || "").replace(/\s+/g, " ").trim().slice(0, 600);
    if (!text) return json({ error: "empty" }, 400);
    const id = String(b.id || ts).replace(/[^a-zA-Z0-9-]/g, "").slice(0, 40) || String(ts);
    const line = { id, role, text, ts };
    await store.setJSON(`${room}/l/${ts}-${id}`, line);
    await store.setJSON(`${room}/p/${role}`, { text: "", ts, listening: !!b.listening });
    return json({ ok: true, line });
  }

  if (b.type === "partial" || b.type === "ping") {
    await store.setJSON(`${room}/p/${role}`, {
      text: String(b.text || "").slice(0, 400),
      ts,
      listening: !!b.listening,
    });
    return json({ ok: true });
  }

  return json({ error: "type" }, 400);
};

export const config = { path: "/api/relay" };
