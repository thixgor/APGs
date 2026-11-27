// Local cache of the SERVER copy of the acervo (IndexedDB). It is never shown
// on its own: on boot it is only used as the base for an incremental fetch
// ("what changed since I was last here?"), so a returning visitor downloads a
// few KB instead of every APG with every image. Any doubt → full download.
//
// Layout: one small meta record + one record per APG, so a save rewrites only
// the APG that changed (not the whole acervo, images included).

import { idbBatch, idbGet, idbGetMany } from "./db";

const META = "sync-meta-v2";
const DOC = (id: string) => `sync-doc-v2:${id}`;

export interface CacheMeta {
  v: 2;
  /** Server clock of the fetch this cache is consistent with. */
  serverTime: number;
  /** Local display order of the APG ids. */
  order: string[];
  /** id → server `updatedAt` of the cached copy (only ids listed here count). */
  stamps: Record<string, number>;
}

export interface SyncCache extends CacheMeta {
  /** id → JSON of the APG exactly as stored on the server. */
  docs: Record<string, string>;
}

export async function readCache(): Promise<SyncCache | null> {
  try {
    const meta = await idbGet<CacheMeta>(META);
    if (!meta || meta.v !== 2 || typeof meta.serverTime !== "number" || !meta.stamps) return null;
    const ids = Object.keys(meta.stamps);
    const vals = await idbGetMany<string>(ids.map(DOC));
    const docs: Record<string, string> = {};
    ids.forEach((id, i) => {
      if (typeof vals[i] === "string") docs[id] = vals[i]!;
    });
    return { ...meta, docs };
  } catch {
    return null; // IndexedDB blocked (private mode, etc.) → just no cache
  }
}

/** Save the meta plus only the APGs that changed; drop the removed ones. */
export async function writeCache(
  meta: CacheMeta,
  changed: Record<string, string>,
  removed: string[]
): Promise<void> {
  try {
    await idbBatch(
      [[META, meta], ...Object.entries(changed).map(([id, j]) => [DOC(id), j] as [string, unknown])],
      removed.map(DOC)
    );
  } catch {
    /* quota / blocked — the cache is an optimization only */
  }
}
