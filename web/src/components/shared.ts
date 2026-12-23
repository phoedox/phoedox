import { css } from "lit";

/**
 * Shared component styles. Motion follows the animate skill:
 * transform/opacity only, strong ease-out, < 300ms, hover gated to fine
 * pointers, reduced motion keeps fades but drops movement.
 */
export const base = css`
  :host { color: var(--fg); font-family: var(--font-body); }
  *, *::before, *::after { box-sizing: border-box; }
  .avatar { border-radius: 50%; object-fit: cover; flex: none; display: inline-grid; place-items: center; background: var(--accent-soft); color: var(--fg);
    font-family: var(--font-mono); font-weight: 600; vertical-align: middle; }
  a { color: var(--link, var(--accent)); }
  h1, h2, h3 { font-family: var(--font-display); line-height: 1.15; margin: 0; text-wrap: balance; }
  .ico { display: inline-block; vertical-align: -3px; flex: none; }
  .muted { color: var(--muted); }
  .mono { font-family: var(--font-mono); font-size: 0.9em; }

  button, .btn {
    font: inherit; font-weight: 600; font-size: 14px; display: inline-flex; align-items: center; gap: 6px;
    border-radius: var(--radius, 8px); padding: var(--ctl-py, 7px) 14px; border: 1px solid transparent; cursor: pointer; text-decoration: none;
    background: var(--btn-bg, var(--accent)); color: var(--btn-fg, var(--surface));
    transition: transform var(--dur-press) var(--ease-out), background-color var(--dur-fast) ease, border-color var(--dur-fast) ease;
  }
  button:active, .btn:active { transform: scale(0.97); }
  button.ghost, .btn.ghost { background: var(--btn-ghost-bg, var(--surface)); color: var(--btn-ghost-fg, var(--fg)); border-color: var(--line); }
  button.danger { background: var(--surface); color: var(--bad); border-color: var(--line); }
  button:disabled { opacity: 0.5; cursor: not-allowed; transform: none; }
  @media (hover: hover) and (pointer: fine) {
    button.ghost:hover, .btn.ghost:hover, button.danger:hover { border-color: var(--muted); }
  }
  :focus-visible { outline: 2px solid var(--focus, var(--accent)); outline-offset: 2px; }

  label.field { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); }
  input, textarea, select {
    font: inherit; font-size: 14px; color: var(--fg); background: var(--input-bg, var(--surface));
    border: 1px solid var(--input-border, var(--line)); border-radius: var(--radius, 8px); padding: var(--input-py, 8px) 10px; width: 100%;
  }
  /* Checkboxes and radio buttons in Phoedox style (tokens, both themes). min-* keep the size where a component sets width: auto. */
  input[type="checkbox"]:not(.raw), input[type="radio"]:not(.raw) {
    appearance: none; -webkit-appearance: none; flex: none; box-sizing: border-box;
    width: 18px; height: 18px; min-width: 18px; min-height: 18px; padding: 0; margin: 0; vertical-align: -4px;
    display: inline-grid; place-content: center; cursor: pointer;
    border: 1.5px solid color-mix(in srgb, var(--muted) 70%, var(--line)); border-radius: calc(var(--radius) * 0.625); background: var(--input-bg, var(--surface));
    transition: background-color var(--dur-fast) ease, border-color var(--dur-fast) ease;
  }
  input[type="radio"]:not(.raw) { border-radius: 50%; }
  input[type="checkbox"]:not(.raw)::before {
    content: ""; width: 11px; height: 11px; background: var(--on-color); transform: scale(0); transition: transform 120ms var(--ease-out);
    clip-path: polygon(14% 44%, 0 65%, 50% 100%, 100% 16%, 80% 0%, 43% 62%);
  }
  input[type="radio"]:not(.raw)::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); transform: scale(0); transition: transform 120ms var(--ease-out); }
  input[type="checkbox"]:not(.raw):checked, input[type="checkbox"]:not(.raw):indeterminate { background: var(--accent); border-color: var(--accent); }
  input[type="checkbox"]:not(.raw):checked::before, input[type="radio"]:not(.raw):checked::before { transform: scale(1); }
  input[type="checkbox"]:not(.raw):indeterminate::before { clip-path: none; height: 2px; width: 9px; transform: scale(1); }
  input[type="radio"]:not(.raw):checked { border-color: var(--accent); }
  input[type="checkbox"]:not(.raw):focus-visible, input[type="radio"]:not(.raw):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  input[type="checkbox"]:not(.raw):disabled, input[type="radio"]:not(.raw):disabled { opacity: .5; cursor: not-allowed; }
  @media (hover: hover) and (pointer: fine) {
    input[type="checkbox"]:not(.raw):not(:disabled):not(:checked):hover, input[type="radio"]:not(.raw):not(:disabled):hover { border-color: var(--accent); }
  }
  @media (prefers-reduced-motion: reduce) {
    input[type="checkbox"]:not(.raw), input[type="radio"]:not(.raw), input[type="checkbox"]:not(.raw)::before, input[type="radio"]:not(.raw)::before { transition: none; }
  }
  textarea { resize: vertical; min-height: 120px; font-family: var(--font-mono); font-size: 13px; line-height: 1.55; }
  .card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-card, 12px); padding: 18px; }
  .chip { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; padding: 2px 9px; border-radius: 999px; background: var(--surface2); color: var(--muted); }
  .error { color: var(--bad); font-size: 13px; }
  .status-accepted { color: var(--good); }
  .status-rejected, .status-deprecated, .status-superseded { color: var(--bad); }
  .status-partially_superseded { color: var(--signal); }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }

  /* Content swap between documents (tens of times a day): barely-there fade. */
  .enter {
    transition: opacity var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
    @starting-style { opacity: 0; transform: translateY(4px); }
  }
  @media (prefers-reduced-motion: reduce) {
    .enter { transition: opacity var(--dur-fast) ease; @starting-style { opacity: 0; transform: none; } }
    button:active, .btn:active { transform: none; }
  }
`;

/** Collapsible form sections: <details class="sec" open><summary>${chev}…</summary><div class="body">…</div></details>. */
export const foldCss = css`
  details.sec { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); background: var(--surface); margin: 0 0 12px; }
  details.sec > summary { list-style: none; cursor: pointer; padding: 10px 14px; font: 600 14px/1.2 var(--font-display); display: flex; gap: 8px; align-items: center; user-select: none; border-radius: calc(var(--radius) * 1.25); }
  details.sec > summary::-webkit-details-marker { display: none; }
  details.sec:not([open]) > summary { color: var(--muted); }
  details.sec > summary .count { color: var(--muted); font: 400 12.5px var(--font-body); }
  .chev { display: inline-flex; color: var(--muted); }
  details[open] > summary > .chev { transform: rotate(90deg); }
  @media (hover: hover) and (pointer: fine) { details.sec > summary:hover { background: var(--hover, var(--bg)); } }
  details.sec > .body { padding: 0 14px 14px; display: grid; gap: 10px; }
`;
