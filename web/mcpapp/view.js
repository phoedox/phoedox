/*
 * Phoedox view in AI chats (MCP Apps, ADR-0133).
 *
 * One plain script: the host (Claude, ChatGPT, VS Code …) shows this page in
 * a sandboxed frame and talks to it with JSON-RPC over postMessage. The
 * page draws the result of show_board, show_page, show_app and show_graph
 * (structuredContent); clicks go back through the host as tools/call of
 * view_action with the token from the result's _meta. Texts from Phoedox
 * are set as text; page HTML comes sanitised from the server.
 */
(() => {
  "use strict";

  const ICONS = {"external-link":"<path d=\"M15 3h6v6\"/><path d=\"M10 14 21 3\"/><path d=\"M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6\"/>","check":"<path d=\"M20 6 9 17l-5-5\"/>","chevron-right":"<path d=\"m9 18 6-6-6-6\"/>","list-checks":"<path d=\"M13 5h8\"/><path d=\"M13 12h8\"/><path d=\"M13 19h8\"/><path d=\"m3 17 2 2 4-4\"/><path d=\"m3 7 2 2 4-4\"/>","user":"<path d=\"M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2\"/><circle cx=\"12\" cy=\"7\" r=\"4\"/>","calendar":"<path d=\"M8 2v3\"/><path d=\"M16 2v3\"/><rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"2\"/><path d=\"M3 9h18\"/>","info":"<circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"M12 16v-4\"/><path d=\"M12 8h.01\"/>","grip-vertical":"<circle cx=\"9\" cy=\"12\" r=\"1\"/><circle cx=\"9\" cy=\"5\" r=\"1\"/><circle cx=\"9\" cy=\"19\" r=\"1\"/><circle cx=\"15\" cy=\"12\" r=\"1\"/><circle cx=\"15\" cy=\"5\" r=\"1\"/><circle cx=\"15\" cy=\"19\" r=\"1\"/>","maximize-2":"<path d=\"M15 3h6v6\"/><path d=\"m21 3-7 7\"/><path d=\"m3 21 7-7\"/><path d=\"M9 21H3v-6\"/>"};

  const STR = {
    en: {
      loading: "Loading from Phoedox …", open: "Open in Phoedox", fullscreen: "Full screen", cards: "cards", empty: "No cards.",
      moveTo: "Move to", checklist: "Checklist", moved: "Card moved", saved: "Saved", failed: "That did not work",
      readOnly: "View only: you may not change this here.", context: "Context", decision: "Decision", consequences: "Consequences",
      alternatives: "Alternatives", options: "Options", comment: "Comment (optional)", choose: "Choose", chooseAgain: "Change choice",
      nothingFits: "Nothing fits", decided: "Your choice is saved", chosen: "chosen", pickOne: "Pick an option first.",
      appNote: "Inside the chat the app has no access to project data, devices or AI.", appUnavailable: "Not available inside an AI chat; open the app in Phoedox.",
      graphTitle: "Knowledge graph", graphHint: "Click an entry to centre on it.", truncated: "Only part of the graph is shown.", noEntries: "No entries yet.", cancelled: "Cancelled.",
      status: { proposed: "proposed", accepted: "accepted", rejected: "rejected", deprecated: "deprecated", superseded: "superseded", partially_superseded: "partly superseded" },
    },
    de: {
      loading: "Lade aus Phoedox …", open: "In Phoedox öffnen", fullscreen: "Vollbild", cards: "Karten", empty: "Keine Karten.",
      moveTo: "Verschieben nach", checklist: "Checkliste", moved: "Karte verschoben", saved: "Gespeichert", failed: "Das hat nicht geklappt",
      readOnly: "Nur ansehen: Du darfst das hier nicht ändern.", context: "Kontext", decision: "Entscheidung", consequences: "Konsequenzen",
      alternatives: "Alternativen", options: "Optionen", comment: "Kommentar (optional)", choose: "Auswählen", chooseAgain: "Auswahl ändern",
      nothingFits: "Nichts passt", decided: "Deine Auswahl ist gespeichert", chosen: "gewählt", pickOne: "Wähle zuerst eine Option.",
      appNote: "Im Chat hat die App keinen Zugriff auf Projektdaten, Geräte oder KI.", appUnavailable: "Im KI-Chat nicht verfügbar; öffne die App in Phoedox.",
      graphTitle: "Wissensnetz", graphHint: "Klicke einen Eintrag an, um ihn in die Mitte zu holen.", truncated: "Es wird nur ein Teil des Netzes gezeigt.", noEntries: "Noch keine Einträge.", cancelled: "Abgebrochen.",
      status: { proposed: "vorgeschlagen", accepted: "angenommen", rejected: "abgelehnt", deprecated: "veraltet", superseded: "ersetzt", partially_superseded: "teilweise ersetzt" },
    },
  };
  let lang = /^de\b/i.test(navigator.language || "") ? "de" : "en";
  const t = (k) => STR[lang][k] ?? STR.en[k] ?? k;

  // --- talking to the host (JSON-RPC 2.0 over postMessage) ------------------
  const host = window.parent;
  let seq = 0;
  const pending = new Map();
  const send = (m) => host.postMessage(Object.assign({ jsonrpc: "2.0" }, m), "*");
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    send({ id, method, params: params || {} });
  });
  const notify = (method, params) => send({ method, params: params || {} });

  let ctx = {};
  let modes = [];
  let state = null; // { data, token }

  addEventListener("message", (e) => {
    if (e.source !== host) return;
    const m = e.data;
    if (!m || m.jsonrpc !== "2.0") return;
    if (m.id !== undefined && !m.method) {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message || "error"));
      else p.resolve(m.result);
      return;
    }
    switch (m.method) {
      case "ui/notifications/tool-result": show(m.params); break;
      case "ui/notifications/host-context-changed": applyContext(m.params); break;
      case "ui/notifications/tool-cancelled": if (!state) message(t("cancelled")); break;
    }
    // Requests from the host (teardown, ping) get an empty answer.
    if (m.id !== undefined && m.method) send({ id: m.id, result: {} });
  });

  function applyContext(c) {
    if (!c) return;
    ctx = Object.assign(ctx, c);
    if (c.theme) document.documentElement.dataset.theme = c.theme === "dark" ? "dark" : "light";
    if (c.locale) lang = /^de\b/i.test(c.locale) ? "de" : "en";
    if (c.availableDisplayModes) modes = c.availableDisplayModes;
    document.documentElement.lang = lang;
    if (state && (c.locale || c.displayMode)) render();
    sendFrame();
  }

  const openLink = (url) => request("ui/open-link", { url }).catch(() => window.open(url, "_blank", "noopener"));

  /** A tool call through the host; its result replaces what the view shows. */
  async function callTool(name, args) {
    const res = await request("tools/call", { name, arguments: args });
    if (!res || res.isError) {
      const text = res && res.content && res.content[0] && res.content[0].text;
      throw new Error(text || t("failed"));
    }
    show(res);
    return res;
  }
  const act = (args) => callTool("view_action", Object.assign({ token: state.token }, args));

  // --- size ------------------------------------------------------------------
  let lastH = 0;
  function sendFrame() {
    const h = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (h === lastH) return;
    lastH = h;
    notify("ui/notifications/size-changed", { width: Math.ceil(document.documentElement.scrollWidth), height: h });
  }
  new ResizeObserver(sendFrame).observe(document.documentElement);

  // --- small DOM helpers -----------------------------------------------------
  const root = document.getElementById("root");
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "class") el.className = v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    for (const c of kids.flat()) if (c !== undefined && c !== null && c !== false) el.append(c instanceof Node ? c : String(c));
    return el;
  }
  function icon(name) {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("class", "i");
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = ICONS[name] || "";
    return s;
  }
  let toastTimer = 0;
  function toast(text, bad) {
    const el = document.getElementById("toast");
    el.textContent = text;
    el.className = bad ? "bad" : "";
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, bad ? 5000 : 2200);
  }
  function message(text, cls) {
    root.replaceChildren(h("div", { class: "card-shell" }, h("div", { class: cls || "loading" }, text)));
  }
  function header(title, sub, extra) {
    const d = state.data;
    const tools = [];
    if (extra) tools.push(extra);
    if (modes.includes("fullscreen") && ctx.displayMode !== "fullscreen") {
      tools.push(h("button", { class: "btn icon", title: t("fullscreen"), "aria-label": t("fullscreen"), onclick: () => request("ui/request-display-mode", { mode: "fullscreen" }).catch(() => {}) }, icon("maximize-2")));
    }
    if (d.url) tools.push(h("button", { class: "btn", title: t("open"), "aria-label": t("open"), onclick: () => openLink(d.url) }, icon("external-link"), h("span", { class: "lbl" }, t("open"))));
    return h("header", { class: "bar" }, h("div", { class: "what" }, h("h1", { title }, title), h("div", { class: "sub" }, sub)), ...tools);
  }
  /** Links in rendered pages open through the host (the frame cannot navigate). */
  function catchLinks(el) {
    el.addEventListener("click", (e) => {
      const a = e.target.closest && e.target.closest("a[href]");
      if (!a) return;
      e.preventDefault();
      const href = a.getAttribute("href");
      if (/^https?:/i.test(href)) openLink(href);
      else if (href.startsWith("/") && state.data.url) openLink(new URL(href, state.data.url).href);
    });
  }

  // --- showing a result ------------------------------------------------------
  function show(result) {
    if (!result) return;
    if (result.isError) {
      const text = result.content && result.content[0] && result.content[0].text;
      message(text || t("failed"), "error");
      return;
    }
    const data = result.structuredContent;
    if (!data || !data.view) return;
    const token = (result._meta && result._meta["phoedox/viewToken"]) || (state && state.data.url === data.url ? state.token : "");
    state = { data, token };
    render();
  }

  function render() {
    const d = state.data;
    const draw = { board, page, decision, app, graph }[d.view];
    if (!draw) return;
    root.replaceChildren(h("div", { class: "card-shell" }, draw(d)));
    sendFrame();
  }

  // --- board -----------------------------------------------------------------
  const open = new Set();
  let dragged = null;

  function board(d) {
    const can = d.canEdit && !!state.token;
    const total = d.cards.length;
    const wrap = h("div", {}, header(d.title, `${d.project.name} · ${total} ${t("cards")}`));
    const cols = h("div", { class: "cols" });
    for (const c of d.columns) {
      const cards = d.cards.filter((x) => x.column === c.id).sort((a, b) => a.position - b.position);
      const col = h("section", { class: "col", "aria-label": c.name }, h("h2", {}, h("span", {}, c.name), h("span", {}, String(cards.length))));
      if (can) {
        col.addEventListener("dragover", (e) => { if (dragged) { e.preventDefault(); col.classList.add("over"); } });
        col.addEventListener("dragleave", () => col.classList.remove("over"));
        col.addEventListener("drop", (e) => { e.preventDefault(); col.classList.remove("over"); if (dragged && dragged.column !== c.id) move(dragged, c.id); });
      }
      for (const card of cards) col.append(taskCard(d, card, can));
      if (!cards.length) col.append(h("div", { class: "muted", style: "font-size:12px;padding:4px" }, t("empty")));
      cols.append(col);
    }
    wrap.append(cols);
    if (!d.canEdit) wrap.append(h("div", { class: "note" }, icon("info"), t("readOnly")));
    return wrap;
  }

  function taskCard(d, card, can) {
    const subs = card.subtasks || [];
    const doneSubs = subs.filter((s) => s.done).length;
    const meta = h("div", { class: "meta" },
      card.priority >= 2 ? h("span", { class: `prio p${card.priority}`, title: `P${card.priority}` }) : null,
      card.assignee ? h("span", { class: "chip" }, icon("user"), card.assignee) : null,
      card.due ? h("span", { class: "chip" }, icon("calendar"), card.due) : null,
      subs.length ? h("span", { class: "chip" + (doneSubs === subs.length ? " good" : "") }, icon("list-checks"), `${doneSubs}/${subs.length}`) : null,
      ...(card.labels || []).map((l) => h("span", { class: "chip" }, l)));
    const el = h("article", { class: "task", draggable: can ? "true" : null, tabindex: "0", "aria-expanded": open.has(card.id) ? "true" : "false" },
      h("div", { class: "t" }, card.title), meta);
    const toggle = (e) => {
      if (e.target.closest(".more")) return;
      if (open.has(card.id)) open.delete(card.id); else open.add(card.id);
      render();
    };
    el.addEventListener("click", toggle);
    el.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === el) { e.preventDefault(); toggle(e); } });
    if (can) {
      el.addEventListener("dragstart", (e) => { dragged = card; el.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", card.id); });
      el.addEventListener("dragend", () => { dragged = null; el.classList.remove("dragging"); });
    }
    if (open.has(card.id)) {
      const more = h("div", { class: "more" });
      for (const s of subs) {
        const box = h("input", { type: "checkbox", checked: s.done, disabled: !can });
        box.addEventListener("change", () => subtask(card, s, box));
        more.append(h("label", { class: "sub" + (s.done ? " done" : "") }, box, h("span", {}, s.title)));
      }
      const row = h("div", { class: "row" });
      if (can) {
        const sel = h("select", { "aria-label": t("moveTo") }, ...d.columns.map((c) => h("option", { value: c.id, selected: c.id === card.column }, c.name)));
        sel.addEventListener("change", () => move(card, sel.value));
        row.append(h("span", { class: "muted" }, t("moveTo")), sel);
      }
      row.append(h("button", { class: "btn", onclick: () => openLink(card.url) }, icon("external-link"), t("open")));
      more.append(row);
      el.append(more);
    }
    return el;
  }

  async function move(card, column) {
    const before = card.column;
    card.column = column;
    card.position = Number.MAX_SAFE_INTEGER;
    render();
    try {
      await act({ action: "move_task", task: card.id, column });
      toast(t("moved"));
    } catch (err) {
      card.column = before;
      render();
      toast(err.message || t("failed"), true);
    }
  }

  async function subtask(card, s, box) {
    box.disabled = true;
    try {
      await act({ action: "subtask", task: card.id, subtask: s.id, done: box.checked });
    } catch (err) {
      box.checked = !box.checked;
      box.disabled = false;
      toast(err.message || t("failed"), true);
    }
  }

  // --- page ------------------------------------------------------------------
  function page(d) {
    const body = h("div", { class: "doc" });
    body.innerHTML = d.html || "";
    catchLinks(body);
    const boxes = [...body.querySelectorAll('input[type="checkbox"]')];
    const can = d.canEdit && !!state.token && boxes.length === d.tasks;
    boxes.forEach((b, n) => {
      b.disabled = !can;
      if (!can) return;
      b.addEventListener("change", async () => {
        boxes.forEach((x) => { x.disabled = true; });
        try {
          await act({ action: "tick", n, checked: b.checked, count: boxes.length, version: d.version });
          toast(t("saved"));
        } catch (err) {
          b.checked = !b.checked;
          boxes.forEach((x) => { x.disabled = false; });
          toast(err.message || t("failed"), true);
        }
      });
    });
    return h("div", {}, header(d.title, d.project.name), body);
  }

  // --- decision --------------------------------------------------------------
  let picked = null;

  function decision(d) {
    const status = (STR[lang].status || {})[d.status] || d.status;
    const chip = h("span", { class: "chip" + (d.status === "accepted" ? " good" : d.status === "proposed" ? " signal" : "") }, status);
    const body = h("div", { class: "doc" });
    catchLinks(body);
    for (const k of ["context", "decision", "consequences", "alternatives"]) {
      if (!d[k]) continue;
      const sec = h("div", { class: "sec" }, h("h3", {}, t(k)));
      const content = h("div", {});
      content.innerHTML = d[k];
      sec.append(content);
      body.append(sec);
    }
    const opts = d.options || [];
    const many = d.select === "many";
    const chosen = new Set(d.chosen || []);
    const can = d.canEdit && !!state.token && opts.length > 0 && ["proposed", "accepted"].includes(d.status);
    if (picked === null || picked.doc !== d.url) picked = { doc: d.url, ids: new Set(chosen) };
    if (opts.length) {
      const list = h("div", { class: "opts", role: many ? "group" : "radiogroup", "aria-label": t("options") });
      for (const o of opts) {
        const input = h("input", { type: many ? "checkbox" : "radio", name: "opt", value: o.id, checked: picked.ids.has(o.id), disabled: !can });
        const desc = h("div", { class: "od" });
        desc.innerHTML = o.html || "";
        const row = h("label", { class: "opt" + (chosen.has(o.id) ? " chosen" : "") + (can && picked.ids.has(o.id) ? " sel" : "") }, input,
          h("div", {}, h("div", { class: "ot" }, o.title, chosen.has(o.id) ? h("span", { class: "chip good", style: "margin-left:6px" }, icon("check"), t("chosen")) : null), desc));
        input.addEventListener("change", () => {
          if (!many) picked.ids.clear();
          if (input.checked) picked.ids.add(o.id); else picked.ids.delete(o.id);
          render();
        });
        list.append(row);
      }
      body.append(h("div", { class: "sec" }, h("h3", {}, t("options")), list));
    }
    if (can) {
      const comment = h("textarea", { placeholder: t("comment"), "aria-label": t("comment") });
      const go = h("button", { class: "btn primary" }, icon("check"), d.status === "proposed" ? t("choose") : t("chooseAgain"));
      const none = h("button", { class: "btn" }, t("nothingFits"));
      const submit = async (choice) => {
        const ids = [...picked.ids];
        if (!choice && !ids.length) return toast(t("pickOne"), true);
        go.disabled = none.disabled = true;
        const args = { action: "decide", comment: comment.value.trim(), version: d.version };
        if (choice) args.choice = choice;
        else if (many) args.choices = ids;
        else args.choice = ids[0];
        try {
          await act(args);
          picked = null;
          toast(t("decided"));
        } catch (err) {
          go.disabled = none.disabled = false;
          toast(err.message || t("failed"), true);
        }
      };
      go.addEventListener("click", () => submit(""));
      none.addEventListener("click", () => submit("none"));
      body.append(h("div", { class: "decide" }, comment, h("div", { class: "row" }, go, d.status === "proposed" ? none : null)));
    }
    const title = d.number ? `${d.number} · ${d.title}` : d.title;
    return h("div", {}, header(title, d.project.name, chip), body);
  }

  // --- app -------------------------------------------------------------------
  let appFrame = null;

  function app(d) {
    const sandbox = "allow-scripts allow-forms allow-modals allow-popups allow-downloads" + (d.isolated ? " allow-same-origin" : "");
    if (!appFrame || appFrame.dataset.src !== d.frame) {
      appFrame = h("iframe", { class: "appframe", src: d.frame, sandbox, referrerpolicy: "no-referrer", title: d.title });
      appFrame.dataset.src = d.frame;
    }
    return h("div", {}, header(d.title, d.project.name), appFrame, h("div", { class: "note" }, icon("info"), t("appNote")));
  }

  // The app inside talks to its bridge (core/appbridge.js): this view answers
  // its size, gives it the theme, and declines everything else.
  addEventListener("message", (e) => {
    if (!appFrame || e.source !== appFrame.contentWindow) return;
    const m = e.data;
    if (!m || m.phx !== 1) return;
    if (m.op === "ready" || m.op === "resize") {
      const height = Math.max(160, Math.min(900, Number(m.args && m.args.height) || 0));
      if (height) appFrame.style.height = height + "px";
      if (m.op === "ready") appFrame.contentWindow.postMessage({ phx: 1, event: "theme", dark: document.documentElement.dataset.theme === "dark" }, "*");
      return;
    }
    if (m.id !== undefined) appFrame.contentWindow.postMessage({ phx: 1, id: m.id, error: t("appUnavailable"), code: "unavailable" }, "*");
  });

  // --- graph -----------------------------------------------------------------
  const KIND_COLORS = ["blue", "green", "orange", "purple", "pink", "red", "yellow", "gray"];
  /** One colour per kind, in the order of the kinds' names (distinct up to eight kinds). */
  const kindColors = (nodes) => {
    const kinds = [...new Set(nodes.map((n) => n.kind))].sort();
    return new Map(kinds.map((k, i) => [k, `var(--tc-${KIND_COLORS[i % KIND_COLORS.length]})`]));
  };
  /** The name of a kind or relation in the view's language. */
  const label = (names, id) => (names && names[id] && (names[id][lang] || names[id].en)) || id;

  /** Positions: rings around the focused entry, otherwise a small force layout. */
  function layout(d, W, H) {
    const pos = new Map();
    const nodes = d.nodes;
    const adj = new Map(nodes.map((n) => [n.id, new Set()]));
    for (const e of d.edges) { adj.get(e.from)?.add(e.to); adj.get(e.to)?.add(e.from); }
    if (d.focus && adj.has(d.focus)) {
      const ring = new Map([[d.focus, 0]]);
      let front = [d.focus];
      for (let r = 1; front.length; r++) {
        const next = [];
        for (const id of front) for (const n of adj.get(id) || []) if (!ring.has(n)) { ring.set(n, r); next.push(n); }
        front = next;
      }
      const rings = [];
      for (const n of nodes) { const r = ring.get(n.id) ?? 1; (rings[r] = rings[r] || []).push(n.id); }
      const step = Math.min(W, H) / 2 / Math.max(1, rings.length - 1 + 0.4);
      rings.forEach((ids, r) => ids.forEach((id, i) => {
        if (r === 0) return pos.set(id, [W / 2, H / 2]);
        const a = (i / ids.length) * Math.PI * 2 + r * 0.6;
        pos.set(id, [W / 2 + Math.cos(a) * step * r, H / 2 + Math.sin(a) * step * r]);
      }));
      return pos;
    }
    nodes.forEach((n, i) => {
      const a = (i / nodes.length) * Math.PI * 2;
      pos.set(n.id, [W / 2 + Math.cos(a) * W * 0.35, H / 2 + Math.sin(a) * H * 0.35]);
    });
    const k = Math.sqrt((W * H) / Math.max(1, nodes.length)) * 0.7;
    for (let it = 0; it < 250; it++) {
      const disp = new Map(nodes.map((n) => [n.id, [0, 0]]));
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = pos.get(nodes[i].id), b = pos.get(nodes[j].id);
        let dx = a[0] - b[0], dy = a[1] - b[1];
        const dist = Math.max(0.01, Math.hypot(dx, dy));
        const f = (k * k) / dist;
        dx = (dx / dist) * f; dy = (dy / dist) * f;
        disp.get(nodes[i].id)[0] += dx; disp.get(nodes[i].id)[1] += dy;
        disp.get(nodes[j].id)[0] -= dx; disp.get(nodes[j].id)[1] -= dy;
      }
      for (const e of d.edges) {
        const a = pos.get(e.from), b = pos.get(e.to);
        if (!a || !b) continue;
        let dx = a[0] - b[0], dy = a[1] - b[1];
        const dist = Math.max(0.01, Math.hypot(dx, dy));
        const f = (dist * dist) / k;
        dx = (dx / dist) * f; dy = (dy / dist) * f;
        disp.get(e.from)[0] -= dx; disp.get(e.from)[1] -= dy;
        disp.get(e.to)[0] += dx; disp.get(e.to)[1] += dy;
      }
      const temp = (W / 10) * (1 - it / 250);
      for (const n of nodes) {
        const p = pos.get(n.id), v = disp.get(n.id);
        const len = Math.max(0.01, Math.hypot(v[0], v[1]));
        p[0] = Math.min(W - 30, Math.max(30, p[0] + (v[0] / len) * Math.min(len, temp)));
        p[1] = Math.min(H - 20, Math.max(32, p[1] + (v[1] / len) * Math.min(len, temp)));
      }
    }
    return pos;
  }

  function graph(d) {
    const wrap = h("div", {}, header(d.focus ? (d.nodes.find((n) => n.id === d.focus) || {}).name || t("graphTitle") : t("graphTitle"), d.project.name));
    if (!d.nodes.length) {
      wrap.append(h("div", { class: "empty" }, t("noEntries")));
      return wrap;
    }
    const W = 720, H = Math.max(360, Math.min(620, 160 + d.nodes.length * 9));
    const pos = layout(d, W, H);
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("class", "graph");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", d.title);
    const el = (tag, attrs, text) => {
      const x = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) x.setAttribute(k, String(v));
      if (text !== undefined) x.textContent = text;
      return x;
    };
    const names = new Map(d.nodes.map((n) => [n.id, n.name]));
    const colors = kindColors(d.nodes);
    for (const e of d.edges) {
      const a = pos.get(e.from), b = pos.get(e.to);
      if (!a || !b) continue;
      const line = el("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1] });
      line.append(el("title", {}, `${names.get(e.from)} — ${label(d.relNames, e.rel)} → ${names.get(e.to)}`));
      svg.append(line);
    }
    for (const n of d.nodes) {
      const p = pos.get(n.id);
      if (!p) continue;
      const kind = label(d.kindNames, n.kind);
      const g = el("g", { class: "n" + (n.id === d.focus ? " focus" : ""), tabindex: 0, role: "button", "aria-label": `${n.name} (${kind})` });
      g.append(el("circle", { class: "hit", cx: p[0], cy: p[1], r: 16 }));
      g.append(el("circle", { cx: p[0], cy: p[1], r: n.id === d.focus ? 10 : 7, fill: colors.get(n.kind) }));
      g.append(el("text", { x: p[0], y: p[1] - 12, "text-anchor": "middle" }, n.name.length > 28 ? n.name.slice(0, 27) + "…" : n.name));
      g.append(el("title", {}, `${n.name} · ${kind}`));
      const go = () => {
        if (n.id === d.focus) return openLink(n.url);
        callTool("show_graph", { project: d.project.slug, entity: n.id, depth: 1 }).catch((err) => toast(err.message || t("failed"), true));
      };
      g.addEventListener("click", go);
      g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
      svg.append(g);
    }
    wrap.append(svg);
    const legend = h("div", { class: "legend" }, ...[...colors].map(([k, c]) => h("span", { class: "chip" }, h("span", { class: "dot", style: `background:${c}` }), label(d.kindNames, k))));
    legend.append(h("span", { class: "muted", style: "font-size:12px" }, t("graphHint") + (d.truncated ? " " + t("truncated") : "")));
    wrap.append(legend);
    return wrap;
  }

  // --- start -----------------------------------------------------------------
  message(t("loading"));
  request("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "phoedox-view", version: "1" }, appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] } })
    .then((res) => {
      applyContext(res && res.hostContext);
      notify("ui/notifications/initialized", {});
    })
    .catch(() => notify("ui/notifications/initialized", {}));
})();
