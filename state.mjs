import { getStore } from "@netlify/blobs";

const J = (o, s = 200) =>
  new Response(JSON.stringify(o), {
    status: s,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const MESSAGE = "The washing is done, please collect them immediately.";
const SESSION_MAX_MS = 3 * 60 * 60 * 1000; // stale registrations expire after 3 h

async function sendSms(phone) {
  const url = "https://www.fast2sms.com/dev/bulkV2?" + new URLSearchParams({
    authorization: process.env.FAST2SMS_KEY,
    route: "q",
    message: MESSAGE,
    numbers: phone,
  });
  try { const r = await fetch(url); const d = await r.json(); return r.ok && d.return !== false; }
  catch { return false; }
}

export default async (req) => {
  const store = getStore("washer");
  const now = Date.now();
  let s = (await store.get("state", { type: "json" })) ||
    { user: null, phone: null, registered: 0, minutes: null, updated: 0, seenRunning: false, zeros: 0 };

  if (req.method === "GET") {
    const fresh = now - s.updated < 120000;
    const running = fresh && s.minutes > 0;
    return J({ running, minutes: running ? s.minutes : null, user: s.user, phone: s.phone });
  }

  const b = await req.json().catch(() => ({}));

  // ---- Page: user registers ----
  if (b.action === "register") {
    const name = String(b.name || "").trim().slice(0, 40);
    const phone = String(b.phone || "").replace(/\D/g, "").slice(-10);
    if (!name || !/^[6-9]\d{9}$/.test(phone)) return J({ error: "Enter a name and a valid 10-digit mobile number." }, 400);
    if (s.user && now - s.registered < SESSION_MAX_MS) return J({ error: "Machine is already registered to another user." }, 409);
    s = { ...s, user: name, phone, registered: now, zeros: 0,
          seenRunning: now - s.updated < 120000 && s.minutes > 0 };
    await store.setJSON("state", s);
    return J({ ok: true });
  }

  // ---- receiver.py: new timer reading ----
  if (b.action === "update") {
    if (b.secret !== process.env.UPDATE_SECRET) return J({ error: "forbidden" }, 403);
    const m = parseInt(b.minutes, 10);
    if (Number.isNaN(m)) return J({ error: "bad value" }, 400);
    s.minutes = m; s.updated = now;
    if (m > 0) { s.seenRunning = true; s.zeros = 0; } else s.zeros++;

    // finished: seen running, then 00 on two consecutive readings (avoids misreads)
    if (s.user && s.seenRunning && s.zeros >= 2) {
      if (await sendSms(s.phone)) { s.user = null; s.phone = null; s.seenRunning = false; }
    }
    await store.setJSON("state", s);
    return J({ ok: true });
  }
  return J({ error: "unknown action" }, 400);
};

export const config = { path: "/api/state" };
