import { api } from "./api";

/** Whether a page shows its comments and its attachments (ADR-0126). */
export interface Sections { doc: string; comments: boolean; attachments: boolean }

interface RulesLike { commentsOn?: boolean; attachmentsOn?: boolean }

export const sectionsOf = (doc: string, r?: RulesLike): Sections =>
  ({ doc, comments: r?.commentsOn ?? true, attachments: r?.attachmentsOn ?? true });

/** Loads the page's sections; a failed request shows both. */
export async function loadSections(project: string, doc: string): Promise<Sections> {
  const r = await api<RulesLike>("GET", `/projects/${project}/documents/${doc}/rules`).catch(() => undefined);
  return sectionsOf(doc, r);
}

/** Calls back when someone changes the rules of a page in this window. */
export function onSections(cb: (s: Sections) => void): () => void {
  const h = (e: Event) => {
    const d = (e as CustomEvent).detail;
    if (d?.doc && d.rules) cb(sectionsOf(d.doc, d.rules));
  };
  window.addEventListener("phx-page-rules", h);
  return () => window.removeEventListener("phx-page-rules", h);
}
