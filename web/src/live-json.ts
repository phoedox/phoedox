// Live editing of a plugin document's draft (ADR-0027 drafts, ADR-0087 document
// types): the draft is shared over the same Yjs connection as text pages and
// floor plans. Every item of a collection (a top-level array of objects with an
// "id", e.g. the rooms of a plan) is one entry of a shared map, so people
// working on different items never overwrite each other; everything else is
// one shared entry.

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { MSG_CONTROL, MSG_SNAPSHOT, type Control } from "./collab";

export type Status = "connecting" | "connected" | "disconnected";
export type Json = Record<string, unknown>;
export interface LivePeer { id: number; name: string; color: string; cursor?: unknown }

/** One shared item: collection, position, value. */
interface Item { c: string; o: number; v: Json }

export interface LiveJsonOptions {
  url: string;
  docId: string;
  /** The draft's content, used when the shared state is still empty. */
  initial: Json;
  /** Top-level arrays whose objects (with "id") are shared one by one; default: detected from initial. */
  collections?: string[];
  user: { name: string; color: string };
  onChange: (content: Json) => void;
  onSave: (content: Json) => Promise<void>;
  onPeers?: (peers: LivePeer[]) => void;
  onStatus?: (s: Status) => void;
  onSaving?: (saving: boolean) => void;
  onReset?: (by: string) => void;
  onEnded?: (reason: string, by: string) => void;
}

export interface LiveJson {
  /** Records a local change (the whole new content). */
  apply(next: Json): void;
  content(): Json;
  /** Shares this person's pointer (any small JSON value, e.g. [x, y]; undefined hides it). */
  setCursor(c?: unknown): void;
  undo(): void;
  redo(): void;
  flush(): Promise<void>;
  destroy(): Promise<void>;
}

const SAVE_DELAY = 1200;
const SEP = "\u0001";

const isItem = (x: unknown): x is Json & { id: string } =>
  !!x && typeof x === "object" && !Array.isArray(x) && typeof (x as Json).id === "string" && (x as Json).id !== "";

/** The arrays of a content whose entries all are objects with an id. */
export function detectCollections(c: Json): string[] {
  return Object.keys(c).filter((k) => Array.isArray(c[k]) && (c[k] as unknown[]).length > 0 && (c[k] as unknown[]).every(isItem)).sort();
}

/** Splits a content into shared items and the rest. */
export function splitContent(c: Json, collections: string[]): { items: Map<string, Item>; meta: Json } {
  const items = new Map<string, Item>();
  const meta: Json = {};
  for (const [k, v] of Object.entries(c)) {
    if (collections.includes(k) && Array.isArray(v)) {
      v.forEach((x, i) => {
        if (isItem(x)) items.set(k + SEP + x.id, { c: k, o: i, v: x });
      });
    } else meta[k] = v;
  }
  return { items, meta };
}

/** Builds a content from shared items and the rest, items in their order. */
export function joinContent(meta: Json, items: Iterable<Item>, collections: string[]): Json {
  const out: Json = { ...meta };
  const lists = new Map<string, Item[]>();
  for (const c of collections) lists.set(c, []);
  for (const it of items) lists.get(it.c)?.push(it);
  for (const [c, list] of lists) {
    list.sort((a, b) => a.o - b.o || (String(a.v.id) < String(b.v.id) ? -1 : 1));
    out[c] = list.map((x) => x.v);
  }
  return out;
}

/** What changed between two contents. */
export function diffContent(before: Json, after: Json, collections: string[]): { set: [string, Item][]; del: string[]; meta?: Json } {
  const a = splitContent(before, collections);
  const b = splitContent(after, collections);
  const set: [string, Item][] = [];
  for (const [k, it] of b.items) if (JSON.stringify(a.items.get(k)) !== JSON.stringify(it)) set.push([k, it]);
  const del = [...a.items.keys()].filter((k) => !b.items.has(k));
  return { set, del, meta: JSON.stringify(a.meta) !== JSON.stringify(b.meta) ? b.meta : undefined };
}

export function connectLiveJson(o: LiveJsonOptions): LiveJson {
  const collections = o.collections ?? detectCollections(o.initial);
  const doc = new Y.Doc();
  const items = doc.getMap<Item>("items");
  const meta = doc.getMap<Json>("meta");
  const LOCAL = { local: true };
  const undo = new Y.UndoManager([items, meta], { trackedOrigins: new Set([LOCAL]), captureTimeout: 400 });
  const provider = new WebsocketProvider(o.url, o.docId, doc, { connect: false, disableBc: true });
  const current = () => joinContent(meta.get("v") ?? splitContent(o.initial, collections).meta, items.values(), collections);
  let last = current();

  let dirty = false;
  let timer: number | undefined;
  let saving: Promise<void> | undefined;
  const save = async () => {
    window.clearTimeout(timer);
    if (!dirty) return;
    dirty = false;
    o.onSaving?.(true);
    saving = o.onSave(current()).catch(() => {
      dirty = true;
      timer = window.setTimeout(save, 5000);
    }).finally(() => o.onSaving?.(false));
    await saving;
  };
  const schedule = () => {
    dirty = true;
    window.clearTimeout(timer);
    timer = window.setTimeout(save, SAVE_DELAY);
  };

  doc.on("afterTransaction", (tx: Y.Transaction) => {
    if (!tx.changed.size) return;
    if (tx.origin === LOCAL || tx.origin instanceof Y.UndoManager) schedule();
    last = current();
    if (tx.origin !== LOCAL) o.onChange(last);
  });

  let shouldBootstrap = false;
  provider.messageHandlers[MSG_CONTROL] = (_enc, decoder) => {
    const ctl = JSON.parse(decoding.readVarString(decoder)) as Control;
    if (ctl.type === "bootstrap") shouldBootstrap = true;
    if (ctl.type === "ended") {
      dirty = false;
      window.clearTimeout(timer);
      o.onEnded?.(ctl.reason ?? "", ctl.by ?? "");
    }
    if (ctl.type === "reset") o.onReset?.(ctl.by ?? "");
    if (ctl.type === "compact" && ctl.upto) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SNAPSHOT);
      encoding.writeVarUint(enc, ctl.upto);
      encoding.writeVarUint8Array(enc, Y.encodeStateAsUpdate(doc));
      provider.ws?.send(encoding.toUint8Array(enc));
    }
  };
  provider.on("sync", (synced: boolean) => {
    if (!synced || !shouldBootstrap) return;
    shouldBootstrap = false;
    if (items.size || meta.size) return;
    // The first editor fills the shared state from the draft (not undoable, nothing to save).
    const init = splitContent(o.initial, collections);
    doc.transact(() => {
      for (const [k, it] of init.items) items.set(k, it);
      meta.set("v", init.meta);
    }, "bootstrap");
  });
  provider.on("status", (e: { status: Status }) => o.onStatus?.(e.status));

  provider.awareness.setLocalState({ name: o.user.name, color: o.user.color });
  const emitPeers = () => {
    const peers: LivePeer[] = [];
    provider.awareness.getStates().forEach((s, id) => {
      if (id !== doc.clientID && s?.name) peers.push({ id, name: s.name, color: s.color, cursor: s.cursor ?? undefined });
    });
    o.onPeers?.(peers);
  };
  provider.awareness.on("change", emitPeers);
  const leave = () => provider.awareness.setLocalState(null);
  window.addEventListener("pagehide", leave);
  provider.connect();

  return {
    apply(next) {
      const d = diffContent(last, next, collections);
      if (!d.set.length && !d.del.length && !d.meta) return;
      doc.transact(() => {
        for (const k of d.del) items.delete(k);
        for (const [k, it] of d.set) items.set(k, it);
        if (d.meta) meta.set("v", d.meta);
      }, LOCAL);
    },
    content: current,
    setCursor(c) {
      provider.awareness.setLocalStateField("cursor", c === undefined ? null : c);
    },
    undo: () => undo.undo(),
    redo: () => undo.redo(),
    async flush() {
      await save();
      await saving;
    },
    async destroy() {
      await this.flush().catch(() => {});
      window.removeEventListener("pagehide", leave);
      leave();
      undo.destroy();
      provider.destroy();
      doc.destroy();
    },
  };
}
