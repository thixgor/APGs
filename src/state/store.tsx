// Application state: the list of APGs and the visual theme.
//
// Persistence is now REMOTE and SHARED: the acervo lives in MongoDB Atlas, served
// by the Vercel serverless API in /api. Two people (behind the same shared
// password) edit the same data from different machines. There is no local
// IndexedDB/localStorage copy of the DATA anymore — that used to silo the acervo
// to one PC. Sync model:
//   - Each APG is saved INDEPENDENTLY (debounced) → editing different APGs never
//     clobbers each other; on the same APG, last write wins (agreed trade-off).
//   - A poll every few seconds pulls the peer's changes. APGs with an unsaved
//     local edit ("dirty") are never overwritten by the poll — so your typing is
//     safe until it's saved, then the server copy takes over.
//   - The poll is INCREMENTAL: it asks only for APGs changed since the last
//     fetch (plus the list of ids, to see deletions), and pauses while the tab
//     is hidden. A local IndexedDB cache of the server copy (./cache) makes a
//     returning visit download only the delta — it is never used as the data
//     source on its own, only as the base the server delta is applied to.

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { APG, APGImage, DEFAULT_THEME, ThemeSettings } from "./types";
import {
  AuthError,
  RemoteState,
  deleteApgRemote,
  fetchChanges,
  fetchState,
  getPassword,
  saveApg,
  saveTheme,
  setPassword,
} from "./api";
import { LoginGate } from "../components/LoginGate";
import { readCache, writeCache } from "./cache";

// How often to pull the peer's changes from the server.
const POLL_MS = 7000;
// Debounce before pushing a changed APG / theme to the server.
const SAVE_DEBOUNCE_MS = 800;
// Overlap between incremental fetches, so a write committed just after the
// previous query (or a small clock skew between server instances) is not missed.
const SYNC_MARGIN_MS = 15000;

/** True when `apg` serializes to exactly `json`. */
function lastSavedMatches(apg: APG, json: string): boolean {
  return JSON.stringify(apg) === json;
}

interface AppState {
  apgs: APG[];
  theme: ThemeSettings;
  selectedId: string | null;
}

type Action =
  | { type: "ADD_APG" }
  | { type: "DELETE_APG"; id: string }
  | { type: "SELECT_APG"; id: string | null }
  | { type: "UPDATE_APG"; id: string; patch: Partial<APG> }
  | { type: "ADD_IMAGE"; id: string; image: APGImage }
  | { type: "UPDATE_IMAGE"; id: string; imageId: string; patch: Partial<APGImage> }
  | { type: "REMOVE_IMAGE"; id: string; imageId: string }
  | { type: "MOVE_APG"; id: string; dir: -1 | 1 }
  | { type: "IMPORT_APGS"; apgs: unknown[]; replace?: boolean }
  | { type: "SET_APGS"; apgs: APG[]; selectedId?: string | null }
  | { type: "SET_THEME"; patch: Partial<ThemeSettings> }
  | { type: "RESET_THEME" }
  | { type: "LOAD"; state: AppState };

function uid(): string {
  return Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
}

/** Sanitize an imported/loaded APG object into the canonical shape (stable key
 *  order so JSON diffs used for dirty-tracking are reliable). */
function normalizeApg(a: any, id = uid()): APG {
  return {
    id,
    periodo: Math.max(1, Math.round(Number(a?.periodo)) || 1),
    numero: Math.max(1, Math.round(Number(a?.numero)) || 1),
    titulo: typeof a?.titulo === "string" ? a.titulo : "",
    objetivosRaw: typeof a?.objetivosRaw === "string" ? a.objetivosRaw : "",
    conteudoRaw: typeof a?.conteudoRaw === "string" ? a.conteudoRaw : "",
    images: Array.isArray(a?.images) ? a.images : [],
    exercises: Array.isArray(a?.exercises) ? a.exercises : [],
  };
}

/** Loaded from the server: keep the SAME id (so it maps to the same document). */
function loadedApg(a: any): APG {
  return normalizeApg(a, typeof a?.id === "string" ? a.id : uid());
}

/** Public helper: sanitize an imported APG with a fresh id (for the import UI). */
export function importApg(a: unknown): APG {
  return normalizeApg(a);
}

/** Next APG number for a given period (auto-increment helper). */
function nextNumero(apgs: APG[], periodo: number): number {
  const inPeriod = apgs.filter((a) => a.periodo === periodo);
  return inPeriod.length ? Math.max(...inPeriod.map((a) => a.numero)) + 1 : 1;
}

function newApg(apgs: APG[]): APG {
  const periodo = apgs.length ? apgs[apgs.length - 1].periodo : 1;
  return {
    id: uid(),
    periodo,
    numero: nextNumero(apgs, periodo),
    titulo: "",
    objetivosRaw: "",
    conteudoRaw: "",
    images: [],
    exercises: [],
  };
}

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "LOAD":
      return action.state;

    case "ADD_APG": {
      const apg = newApg(state.apgs);
      return { ...state, apgs: [...state.apgs, apg], selectedId: apg.id };
    }

    case "DELETE_APG": {
      const apgs = state.apgs.filter((a) => a.id !== action.id);
      const selectedId =
        state.selectedId === action.id ? apgs[0]?.id ?? null : state.selectedId;
      return { ...state, apgs, selectedId };
    }

    case "SELECT_APG":
      return { ...state, selectedId: action.id };

    case "UPDATE_APG":
      return {
        ...state,
        apgs: state.apgs.map((a) => (a.id === action.id ? { ...a, ...action.patch } : a)),
      };

    case "ADD_IMAGE":
      return {
        ...state,
        apgs: state.apgs.map((a) =>
          a.id === action.id ? { ...a, images: [...a.images, action.image] } : a
        ),
      };

    case "UPDATE_IMAGE":
      return {
        ...state,
        apgs: state.apgs.map((a) =>
          a.id === action.id
            ? {
                ...a,
                images: a.images.map((i) =>
                  i.id === action.imageId ? { ...i, ...action.patch } : i
                ),
              }
            : a
        ),
      };

    case "REMOVE_IMAGE":
      return {
        ...state,
        apgs: state.apgs.map((a) =>
          a.id === action.id
            ? { ...a, images: a.images.filter((i) => i.id !== action.imageId) }
            : a
        ),
      };

    case "MOVE_APG": {
      const idx = state.apgs.findIndex((a) => a.id === action.id);
      const j = idx + action.dir;
      if (idx < 0 || j < 0 || j >= state.apgs.length) return state;
      const apgs = [...state.apgs];
      [apgs[idx], apgs[j]] = [apgs[j], apgs[idx]];
      return { ...state, apgs };
    }

    case "IMPORT_APGS": {
      const incoming = action.apgs.map((a) => normalizeApg(a));
      if (incoming.length === 0) return state;
      const apgs = action.replace ? incoming : [...state.apgs, ...incoming];
      return { ...state, apgs, selectedId: incoming[0].id };
    }

    case "SET_APGS": {
      const apgs = action.apgs;
      const keep = state.selectedId && apgs.some((a) => a.id === state.selectedId);
      const selectedId =
        action.selectedId !== undefined
          ? action.selectedId
          : keep
          ? state.selectedId
          : apgs[0]?.id ?? null;
      return { ...state, apgs, selectedId };
    }

    case "SET_THEME":
      return { ...state, theme: { ...state.theme, ...action.patch } };

    case "RESET_THEME":
      return { ...state, theme: { ...DEFAULT_THEME } };

    default:
      return state;
  }
}

const initialState: AppState = {
  apgs: [],
  theme: { ...DEFAULT_THEME },
  selectedId: null,
};

type Phase = "gate" | "loading" | "ready";

interface Ctx {
  state: AppState;
  dispatch: React.Dispatch<Action>;
  /** Convenience: the currently selected APG, if any. */
  selected: APG | null;
  /** False when the server can't currently be reached (edits are local-only). */
  online: boolean;
  /** Last sync error message (save/poll), if any. */
  syncError: string | null;
}

const AppContext = createContext<Ctx | null>(null);

function BootSplash({ error, onRetry }: { error?: string | null; onRetry?: () => void }) {
  return (
    <div className="boot-splash">
      <div className="boot-mark">D</div>
      {error ? (
        <>
          <div>Não foi possível carregar o acervo.</div>
          <div className="boot-err">{error}</div>
          {onRetry && (
            <button className="btn btn-primary" onClick={onRetry}>
              Tentar de novo
            </button>
          )}
        </>
      ) : (
        <div>Carregando o acervo compartilhado…</div>
      )}
    </div>
  );
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [phase, setPhase] = useState<Phase>(getPassword() ? "loading" : "gate");
  const [online, setOnline] = useState(true);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [bootErr, setBootErr] = useState<string | null>(null);

  // Latest values, readable from timers/intervals without stale closures.
  const latestApgs = useRef<APG[]>(state.apgs);
  latestApgs.current = state.apgs;
  const latestTheme = useRef<ThemeSettings>(state.theme);
  latestTheme.current = state.theme;

  // Sync bookkeeping.
  const lastSaved = useRef<Map<string, string>>(new Map()); // id → last server JSON
  const stamps = useRef<Map<string, number>>(new Map()); // id → server updatedAt of lastSaved
  const lastTheme = useRef<string>("");
  const dirty = useRef<Set<string>>(new Set()); // ids with an unsaved local edit
  const themeDirty = useRef(false);
  const saveTimers = useRef<Map<string, number>>(new Map());
  const themeTimer = useRef<number>();
  // Incremental-sync cursor: server clock of the last successful fetch.
  const cursor = useRef<number | null>(null);
  // A poll found an id it can't resolve incrementally → do one full fetch.
  const needFull = useRef(false);
  // Deleted locally, server not confirmed yet (never resurrected by a poll).
  const pendingDeletes = useRef<Set<string>>(new Set());
  const deleting = useRef<Set<string>>(new Set());
  // Peer changes we ignored because of a local edit → our cached copy of these
  // is not trustworthy until our own save lands.
  const staleIds = useRef<Set<string>>(new Set());
  // Last APG object checked for changes (the reducer keeps the identity of
  // untouched APGs, so we skip re-serializing them — with images inline that's
  // megabytes of JSON per keystroke otherwise).
  const checked = useRef<Map<string, APG>>(new Map());
  const polling = useRef(false);
  const saving = useRef<Set<string>>(new Set()); // ids with a save in flight
  const cacheTimer = useRef<number>();
  // APGs whose server copy changed / disappeared since the last cache write.
  const cacheChanged = useRef<Set<string>>(new Set());
  const cacheRemoved = useRef<Set<string>>(new Set());
  // Only persist after a SUCCESSFUL initial load — otherwise an empty in-memory
  // state could overwrite the real acervo on the server.
  const canPersist = useRef(false);

  // Drop back to the login screen (bad/expired password).
  const toGate = useCallback(() => {
    setPassword(null);
    canPersist.current = false;
    lastSaved.current.clear();
    stamps.current.clear();
    dirty.current.clear();
    checked.current.clear();
    cursor.current = null;
    setPhase("gate");
  }, []);

  // --- Local cache of the server copy (debounced) ---------------------------
  const persistCache = useCallback(() => {
    window.clearTimeout(cacheTimer.current);
    cacheTimer.current = window.setTimeout(() => {
      if (cursor.current === null || !canPersist.current) return;
      const st: Record<string, number> = {};
      const changed: Record<string, string> = {};
      const removed = new Set(cacheRemoved.current);
      for (const [id, json] of lastSaved.current) {
        const s = stamps.current.get(id);
        // Unknown server version, a peer edit we ignored, or a delete in flight
        // → leave it out; on the next boot a full fetch settles it.
        if (s === undefined || staleIds.current.has(id) || pendingDeletes.current.has(id)) {
          removed.add(id);
          continue;
        }
        st[id] = s;
        if (cacheChanged.current.has(id)) changed[id] = json;
      }
      for (const id of Object.keys(st)) removed.delete(id);
      cacheChanged.current.clear();
      cacheRemoved.current.clear();
      writeCache(
        {
          v: 2,
          serverTime: cursor.current,
          order: latestApgs.current.map((a) => a.id),
          stamps: st,
        },
        changed,
        Array.from(removed)
      );
    }, 1500);
  }, []);

  /** Stamps the client already holds that the server may skip re-sending. */
  const knownSince = (since: number, map: Map<string, number>) => {
    const out = new Map<string, number>();
    for (const [id, s] of map) if (s >= since) out.set(id, s);
    return out;
  };

  // --- Initial load ---------------------------------------------------------
  const boot = useCallback(async () => {
    setBootErr(null);
    try {
      let list: any[] | null = null;
      let remoteTheme: RemoteState["theme"] = null;
      let serverTime: number | null = null;
      let st = new Map<string, number>();
      // ids whose copy did not come from the cache (must be (re)written to it).
      let fresh = new Set<string>();

      // Returning visitor: fetch only what changed since the cached snapshot.
      const cache = await readCache();
      if (cache) {
        try {
          const since = cache.serverTime - SYNC_MARGIN_MS;
          const remote = await fetchChanges(
            since,
            knownSince(since, new Map(Object.entries(cache.stamps)))
          );
          if (remote.ids && typeof remote.serverTime === "number") {
            const ids = new Set(remote.ids);
            const changed = new Map(remote.apgs.map((a) => [a.id, a]));
            const order = [
              ...cache.order.filter((id) => ids.has(id)),
              ...remote.ids.filter((id) => !cache.order.includes(id)),
            ];
            const out: any[] = [];
            let complete = true;
            for (const id of order) {
              const c = changed.get(id);
              if (c) {
                out.push(c);
                fresh.add(id);
                const s = remote.stamps?.[id];
                if (s !== undefined) st.set(id, s);
              } else if (cache.docs[id] !== undefined) {
                out.push(JSON.parse(cache.docs[id]));
                st.set(id, cache.stamps[id]);
              } else {
                complete = false;
                break;
              }
            }
            if (!complete) fresh = new Set();
            if (complete) {
              list = out;
              remoteTheme = remote.theme;
              serverTime = remote.serverTime;
            }
          }
        } catch (e) {
          if (e instanceof AuthError) throw e;
          /* any other problem → fall back to the full download below */
        }
      }

      if (!list) {
        const remote = await fetchState();
        list = remote.apgs;
        fresh = new Set(list.map((a: any) => a.id));
        remoteTheme = remote.theme;
        serverTime = typeof remote.serverTime === "number" ? remote.serverTime : null;
        st = new Map(Object.entries(remote.stamps ?? {}));
      }

      const apgs = list.map(loadedApg);
      const theme = { ...DEFAULT_THEME, ...(remoteTheme ?? {}) };
      lastSaved.current = new Map(apgs.map((a) => [a.id, JSON.stringify(a)]));
      stamps.current = st;
      lastTheme.current = JSON.stringify(theme);
      cursor.current = serverTime;
      needFull.current = false;
      dirty.current.clear();
      staleIds.current.clear();
      cacheChanged.current = fresh;
      themeDirty.current = false;
      dispatch({ type: "LOAD", state: { apgs, theme, selectedId: apgs[0]?.id ?? null } });
      canPersist.current = true;
      setOnline(true);
      setSyncError(null);
      setPhase("ready");
      persistCache();
    } catch (e) {
      if (e instanceof AuthError) {
        toGate();
        return;
      }
      setBootErr((e as Error).message || "Falha de conexão.");
    }
  }, [toGate, persistCache]);

  useEffect(() => {
    if (phase === "loading") boot();
  }, [phase, boot]);

  // --- Push one APG (debounced) --------------------------------------------
  const scheduleSave = useCallback(
    (id: string) => {
      const timers = saveTimers.current;
      if (timers.has(id)) window.clearTimeout(timers.get(id)!);
      const t = window.setTimeout(() => {
        timers.delete(id);
        const apg = latestApgs.current.find((a) => a.id === id);
        if (!apg) {
          dirty.current.delete(id);
          return;
        }
        const json = JSON.stringify(apg);
        saving.current.add(id);
        saveApg(apg).then(
          (stamp) => {
            saving.current.delete(id);
            lastSaved.current.set(id, json);
            cacheChanged.current.add(id);
            if (stamp !== undefined) stamps.current.set(id, stamp);
            else stamps.current.delete(id);
            staleIds.current.delete(id);
            // Clear dirty only if nothing changed again while saving.
            const now = latestApgs.current.find((a) => a.id === id);
            if (now && (now === apg || JSON.stringify(now) === json)) dirty.current.delete(id);
            setOnline(true);
            setSyncError(null);
            persistCache();
          },
          (e) => {
            saving.current.delete(id);
            if (e instanceof AuthError) toGate();
            else {
              setOnline(false);
              setSyncError((e as Error).message);
            }
          }
        );
      }, SAVE_DEBOUNCE_MS);
      timers.set(id, t);
    },
    [toGate, persistCache]
  );

  // Delete on the server; on failure the id stays pending and the poll retries.
  const pushDelete = useCallback(
    (id: string) => {
      if (deleting.current.has(id)) return;
      deleting.current.add(id);
      deleteApgRemote(id).then(
        () => {
          deleting.current.delete(id);
          pendingDeletes.current.delete(id);
          setOnline(true);
          setSyncError(null);
          persistCache();
        },
        (e) => {
          deleting.current.delete(id);
          if (e instanceof AuthError) toGate();
          else {
            setOnline(false);
            setSyncError((e as Error).message);
          }
        }
      );
    },
    [toGate, persistCache]
  );

  // Detect per-APG changes and deletions, and push them.
  useEffect(() => {
    if (phase !== "ready" || !canPersist.current) return;
    const current = state.apgs;
    const curIds = new Set(current.map((a) => a.id));

    // Deletions: was tracked, now gone locally.
    for (const id of Array.from(lastSaved.current.keys())) {
      if (!curIds.has(id)) {
        lastSaved.current.delete(id);
        stamps.current.delete(id);
        dirty.current.delete(id);
        checked.current.delete(id);
        cacheRemoved.current.add(id);
        if (saveTimers.current.has(id)) {
          window.clearTimeout(saveTimers.current.get(id)!);
          saveTimers.current.delete(id);
        }
        pendingDeletes.current.add(id);
        pushDelete(id);
      }
    }
    for (const id of Array.from(checked.current.keys())) {
      if (!curIds.has(id)) checked.current.delete(id);
    }

    // Upserts: new or changed since last server sync.
    for (const a of current) {
      if (checked.current.get(a.id) === a) continue; // same object → unchanged
      checked.current.set(a.id, a);
      if (lastSaved.current.get(a.id) !== JSON.stringify(a)) {
        dirty.current.add(a.id);
        scheduleSave(a.id);
      }
    }
  }, [state.apgs, phase, scheduleSave, pushDelete]);

  // --- Push theme (debounced) ----------------------------------------------
  useEffect(() => {
    if (phase !== "ready" || !canPersist.current) return;
    const json = JSON.stringify(state.theme);
    if (json === lastTheme.current) return;
    themeDirty.current = true;
    window.clearTimeout(themeTimer.current);
    themeTimer.current = window.setTimeout(() => {
      saveTheme(state.theme).then(
        () => {
          lastTheme.current = json;
          if (JSON.stringify(latestTheme.current) === json) themeDirty.current = false;
          setOnline(true);
          setSyncError(null);
          persistCache();
        },
        (e) => {
          if (e instanceof AuthError) toGate();
          else {
            setOnline(false);
            setSyncError((e as Error).message);
          }
        }
      );
    }, SAVE_DEBOUNCE_MS);
  }, [state.theme, phase, toGate, persistCache]);

  // --- Poll the server and merge peer changes ------------------------------
  // `remote` is either a full snapshot or an incremental one (`ids` present:
  // `apgs` then holds only what changed; everything else is unchanged).
  const mergeRemote = useCallback(
    (remote: RemoteState) => {
      const local = latestApgs.current;
      const localById = new Map(local.map((a) => [a.id, a]));
      const changed = new Map(remote.apgs.map((a) => [a.id, a]));
      const remoteIds = remote.ids ?? remote.apgs.map((a) => a.id);
      const remoteSet = new Set(remoteIds);
      const resultById = new Map<string, APG>();
      let touched = false; // anything to write to the local cache?

      // Server is the source of truth, EXCEPT for APGs with unsaved local edits.
      for (const id of remoteIds) {
        if (pendingDeletes.current.has(id)) continue; // our delete is in flight
        const loc = localById.get(id);
        const raw = changed.get(id);
        if (dirty.current.has(id)) {
          if (loc) resultById.set(id, loc);
          if (raw && !staleIds.current.has(id)) {
            staleIds.current.add(id);
            touched = true;
          }
          continue;
        }
        if (!raw) {
          if (loc) resultById.set(id, loc); // unchanged on the server
          else needFull.current = true; // unknown id we don't hold → resync
          continue;
        }
        // Older than the copy we already hold (a poll that raced our own save).
        const remStamp = remote.stamps?.[id];
        const ourStamp = stamps.current.get(id);
        if (loc && remStamp !== undefined && ourStamp !== undefined && remStamp < ourStamp) {
          resultById.set(id, loc);
          continue;
        }
        const rem = loadedApg(raw);
        const remJson = JSON.stringify(rem);
        if (lastSaved.current.get(id) !== remJson || stamps.current.get(id) !== remStamp) {
          lastSaved.current.set(id, remJson); // adopted → not dirty
          if (remStamp !== undefined) stamps.current.set(id, remStamp);
          else stamps.current.delete(id);
          cacheChanged.current.add(id);
          touched = true;
        }
        staleIds.current.delete(id);
        // Keep the local object when identical, so nothing re-renders/re-diffs.
        if (loc && lastSavedMatches(loc, remJson)) resultById.set(id, loc);
        else resultById.set(id, rem);
      }
      // Local APGs the server doesn't have.
      for (const [id, loc] of localById) {
        if (remoteSet.has(id)) continue;
        if (lastSaved.current.has(id)) {
          // Existed before, gone from server ⇒ deleted by the peer → drop it.
          lastSaved.current.delete(id);
          stamps.current.delete(id);
          dirty.current.delete(id);
          cacheRemoved.current.add(id);
          touched = true;
        } else {
          // Brand-new local APG not yet saved → keep it.
          resultById.set(id, loc);
        }
      }

      // Preserve local order; append genuinely new ids at the end.
      const orderedIds: string[] = [];
      for (const a of local) if (resultById.has(a.id)) orderedIds.push(a.id);
      const seen = new Set(orderedIds);
      for (const id of resultById.keys()) if (!seen.has(id)) orderedIds.push(id);
      const apgs = orderedIds.map((id) => resultById.get(id)!);

      if (apgs.length !== local.length || apgs.some((a, i) => a !== local[i])) {
        dispatch({ type: "SET_APGS", apgs });
      }

      // Theme (don't clobber an in-progress local theme edit).
      if (remote.theme && !themeDirty.current) {
        const t = { ...DEFAULT_THEME, ...remote.theme };
        const tj = JSON.stringify(t);
        if (tj !== JSON.stringify(latestTheme.current)) {
          lastTheme.current = tj;
          dispatch({ type: "SET_THEME", patch: t });
        }
      }
      if (typeof remote.serverTime === "number") cursor.current = remote.serverTime;
      // Only touch IndexedDB when something actually changed (an older cursor
      // in the cache just means a slightly larger delta on the next visit).
      if (touched) persistCache();
    },
    [persistCache]
  );

  const poll = useCallback(async () => {
    if (polling.current) return; // never stack requests on a slow connection
    polling.current = true;
    try {
      for (const id of pendingDeletes.current) pushDelete(id);
      // Retry saves that failed (e.g. while offline): a dirty APG with no save
      // scheduled or in flight.
      for (const id of dirty.current) {
        if (!saveTimers.current.has(id) && !saving.current.has(id)) scheduleSave(id);
      }
      const full = needFull.current || cursor.current === null;
      let remote: RemoteState;
      if (full) {
        remote = await fetchState();
        needFull.current = false;
      } else {
        const since = cursor.current! - SYNC_MARGIN_MS;
        remote = await fetchChanges(since, knownSince(since, stamps.current));
      }
      setOnline(true);
      setSyncError(null);
      mergeRemote(remote);
    } catch (e) {
      if (e instanceof AuthError) toGate();
      else setOnline(false);
    } finally {
      polling.current = false;
    }
  }, [mergeRemote, pushDelete, scheduleSave, toGate]);

  useEffect(() => {
    if (phase !== "ready") return;
    // No polling while the tab is in the background; catch up when it returns.
    const iv = window.setInterval(() => {
      if (!document.hidden) poll();
    }, POLL_MS);
    const onVis = () => {
      if (!document.hidden) poll();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [phase, poll]);

  const selected = state.apgs.find((a) => a.id === state.selectedId) ?? null;

  if (phase === "gate") {
    return <LoginGate onAuthed={() => setPhase("loading")} />;
  }
  if (phase === "loading") {
    return <BootSplash error={bootErr} onRetry={bootErr ? boot : undefined} />;
  }

  return (
    <AppContext.Provider value={{ state, dispatch, selected, online, syncError }}>
      {children}
    </AppContext.Provider>
  );
}

export function useApp(): Ctx {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}

export { uid };
