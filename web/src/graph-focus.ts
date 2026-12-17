// Helpers that keep a large knowledge graph readable: one line per pair of
// entries, a ring of neighbours around the selected entry grouped by
// relation, the neighbourhood of an entry and labels that never overlap.
import type { Pos } from "./graph-layout";

export interface Rel { rel: string; from: string }
/** All relations between two entries, drawn as one line. */
export interface Pair { a: string; b: string; rels: Rel[] }

/** Merges edges between the same two entries into one pair; self loops are dropped. */
export function mergeEdges(edges: { from: string; to: string; rel: string }[]): Pair[] {
  const out = new Map<string, Pair>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    const [a, b] = e.from < e.to ? [e.from, e.to] : [e.to, e.from];
    const key = `${a}\n${b}`;
    let p = out.get(key);
    if (!p) out.set(key, (p = { a, b, rels: [] }));
    if (!p.rels.some((r) => r.rel === e.rel && r.from === e.from)) p.rels.push({ rel: e.rel, from: e.from });
  }
  return [...out.values()];
}

/** Neighbours of one entry that share the same relations, e.g. everyone who died in a place. */
export interface Group { out: string[]; in: string[]; ids: string[] }

/** Groups the neighbours of id by their relations to it (outgoing and incoming); larger groups first. */
export function neighbourGroups(id: string, pairs: Pair[]): Group[] {
  const groups = new Map<string, Group>();
  for (const p of pairs) {
    if (p.a !== id && p.b !== id) continue;
    const other = p.a === id ? p.b : p.a;
    const out = [...new Set(p.rels.filter((r) => r.from === id).map((r) => r.rel))].sort();
    const inn = [...new Set(p.rels.filter((r) => r.from !== id).map((r) => r.rel))].sort();
    const key = `${out.join(",")}|${inn.join(",")}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { out, in: inn, ids: [] }));
    g.ids.push(other);
  }
  return [...groups.values()].sort((x, y) => y.ids.length - x.ids.length || (x.out.join() + x.in.join()).localeCompare(y.out.join() + y.in.join()));
}

/** Where a group's heading goes inside the ring. */
export interface Head { group: Group; x: number; y: number }
export interface Ring { pos: Map<string, Pos>; heads: Head[]; r: number }

/** Spacing between neighbours on the ring, in layout units. */
export const RING_STEP = 36;

/**
 * Puts the groups on a ring around center, one sector per group with an empty
 * slot between groups. The ring grows with the number of neighbours.
 */
export function ringLayout(center: Pos, groups: Group[], order: (a: string, b: string) => number = () => 0): Ring {
  const n = groups.reduce((s, g) => s + g.ids.length, 0);
  const pos = new Map<string, Pos>();
  if (n === 0) return { pos, heads: [], r: 0 };
  const slots = n + (groups.length > 1 ? groups.length : 0);
  const r = Math.max(150, (slots * RING_STEP) / (2 * Math.PI));
  const step = (2 * Math.PI) / Math.max(slots, n === 1 ? 1 : 2);
  let i = groups.length > 1 ? 0.5 : 0;
  const heads: Head[] = [];
  for (const g of groups) {
    const first = i;
    for (const id of [...g.ids].sort(order)) {
      const a = -Math.PI / 2 + i * step;
      pos.set(id, { x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r });
      i++;
    }
    const mid = -Math.PI / 2 + ((first + i - 1) / 2) * step;
    heads.push({ group: g, x: center.x + Math.cos(mid) * r * 0.55, y: center.y + Math.sin(mid) * r * 0.55 });
    if (groups.length > 1) i++;
  }
  return { pos, heads, r };
}

/** Entries reached from center in at most depth steps. */
export function neighbourhood(center: string, pairs: Pair[], depth: number): Map<string, number> {
  const adj = new Map<string, string[]>();
  for (const p of pairs) {
    (adj.get(p.a) ?? adj.set(p.a, []).get(p.a)!).push(p.b);
    (adj.get(p.b) ?? adj.set(p.b, []).get(p.b)!).push(p.a);
  }
  const dist = new Map([[center, 0]]);
  let front = [center];
  for (let d = 1; d <= depth && front.length; d++) {
    const next: string[] = [];
    for (const id of front) for (const o of adj.get(id) ?? []) if (!dist.has(o)) { dist.set(o, d); next.push(o); }
    front = next;
  }
  return dist;
}

/** Number of neighbours per entry. */
export function degrees(pairs: Pair[]): Map<string, number> {
  const d = new Map<string, number>();
  for (const p of pairs) { d.set(p.a, (d.get(p.a) ?? 0) + 1); d.set(p.b, (d.get(p.b) ?? 0) + 1); }
  return d;
}

/** A label's box in layout units; earlier entries win. */
export interface LabelBox { id: string; x: number; y: number; w: number; h: number }

/** Keeps the labels that do not overlap a label placed before them. */
export function placeLabels(boxes: LabelBox[], cell = 60): Set<string> {
  const grid = new Map<string, LabelBox[]>();
  const keep = new Set<string>();
  const cells = (b: LabelBox) => {
    const out: string[] = [];
    for (let gx = Math.floor(b.x / cell); gx <= Math.floor((b.x + b.w) / cell); gx++)
      for (let gy = Math.floor(b.y / cell); gy <= Math.floor((b.y + b.h) / cell); gy++) out.push(`${gx},${gy}`);
    return out;
  };
  for (const b of boxes) {
    const cs = cells(b);
    if (cs.length > 400) continue; // absurdly large at this zoom
    const hit = cs.some((c) => grid.get(c)?.some((o) => b.x < o.x + o.w && o.x < b.x + b.w && b.y < o.y + o.h && o.y < b.y + b.h));
    if (hit) continue;
    keep.add(b.id);
    for (const c of cs) (grid.get(c) ?? grid.set(c, []).get(c)!).push(b);
  }
  return keep;
}
