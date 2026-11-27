// GET /api/state — the shared acervo: APGs + the theme.
// Also doubles as login validation: a 200 means the password was accepted.
//
// Query modes (all GET, all behind the shared password):
//   ?check=1          → auth check only: { ok: true }. Lets the login screen
//                       validate the password without downloading the acervo.
//   (no params)       → full snapshot: { apgs, theme, stamps, serverTime }.
//   ?since=<ms>       → incremental: only APGs whose server `updatedAt` >= since,
//                       plus `ids` (every APG id, to detect deletions). This is
//                       what the poll uses, so a sync costs a few bytes instead
//                       of re-sending every APG (images included) every time.
//   &known=id.stamp,… → (with since) APGs the client already holds at exactly
//                       that `updatedAt` are left out — e.g. the APG it just
//                       saved itself.

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getDb } from "./_lib/mongo.js";
import { checkAuth } from "./_lib/auth.js";
import { docToApg, docToTheme } from "./_lib/shape.js";

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!checkAuth(req, res)) return;
  if (req.method !== "GET") {
    res.status(405).json({ error: "Método não permitido." });
    return;
  }
  if (first(req.query.check)) {
    res.status(200).json({ ok: true });
    return;
  }
  try {
    const serverTime = Date.now();
    const db = await getDb();
    const col = db.collection<any>("apgs");
    const sinceRaw = Number(first(req.query.since));
    const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? sinceRaw : null;

    const known = new Map<string, number>();
    for (const pair of (first(req.query.known) || "").split(",")) {
      const dot = pair.lastIndexOf(".");
      if (dot <= 0) continue;
      const stamp = Number(pair.slice(dot + 1));
      if (Number.isFinite(stamp)) known.set(decodeURIComponent(pair.slice(0, dot)), stamp);
    }

    const themeP = db.collection<any>("meta").findOne({ _id: "theme" });
    let apgDocs: any[];
    let ids: string[] | undefined;
    if (since !== null) {
      const [changed, allIds] = await Promise.all([
        col.find({ updatedAt: { $gte: since } }).toArray(),
        col.find({}, { projection: { _id: 1 } }).toArray(),
      ]);
      apgDocs = changed.filter((d) => known.get(String(d._id)) !== d.updatedAt);
      ids = allIds.map((d) => String(d._id));
    } else {
      apgDocs = await col.find({}).toArray();
    }
    const themeDoc = await themeP;

    const stamps: Record<string, number> = {};
    for (const d of apgDocs) if (typeof d.updatedAt === "number") stamps[String(d._id)] = d.updatedAt;

    res.status(200).json({
      apgs: apgDocs.map(docToApg),
      theme: docToTheme(themeDoc),
      stamps,
      serverTime,
      ...(ids ? { ids } : {}),
    });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
}
