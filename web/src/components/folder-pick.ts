import { SignalWatcher } from "@lit-labs/signals";
import { LitElement, html } from "lit";
import { t } from "../i18n";
import { contentLocale, currentProject, projectFolders } from "../state";

/** Cleans a folder path typed by a person: trims parts, drops empty ones. */
export function cleanFolder(path: string): string {
  return path.split("/").map((x) => x.trim()).filter(Boolean).join("/");
}

/**
 * Folder picker instead of a free-text category: the project's folders
 * (from its pages and its empty folders), "No folder" and "New folder…".
 * Renders into the light DOM so a surrounding form sees the select by name.
 * Fires "change" with detail = the chosen folder path.
 */
export class PhxFolderPick extends SignalWatcher(LitElement) {
  static properties = { value: {}, name: {}, compact: { type: Boolean }, extra: { state: true } };
  value = "";
  name = "category";
  /** Without the visible label text (the select keeps it as aria-label). */
  compact = false;
  /** A new folder typed here that no page uses yet. */
  extra = "";

  createRenderRoot() {
    return this;
  }

  private label(path: string) {
    const p = currentProject.get();
    const lang = contentLocale.get();
    return path.split("/").map((part, i, all) => {
      const sub = all.slice(0, i + 1).join("/");
      return (lang && p?.categoryNames?.[sub]?.[lang]) || part;
    }).join(" › ");
  }

  private pick(e: Event) {
    const sel = e.target as HTMLSelectElement;
    e.stopPropagation();
    if (sel.value === "//new") {
      const v = cleanFolder(prompt(t("folder.new_prompt"), this.value ? `${this.value}/` : "") ?? "");
      if (!v) {
        sel.value = this.value;
        return;
      }
      this.extra = v;
      this.value = v;
    } else this.value = sel.value;
    this.dispatchEvent(new CustomEvent("change", { detail: this.value, bubbles: true, composed: true }));
  }

  render() {
    const all = new Set(projectFolders.get());
    if (this.value) all.add(this.value);
    if (this.extra) all.add(this.extra);
    const paths = [...all].sort((a, b) => a.localeCompare(b));
    const select = html`<select name=${this.name} aria-label=${t("doc.folder")} @change=${this.pick}>
      <option value="" ?selected=${!this.value}>${t("doc.no_folder")}</option>
      ${paths.map((p) => html`<option value=${p} ?selected=${p === this.value}>${this.label(p)}</option>`)}
      <option value="//new">${t("folder.new_option")}</option>
    </select>`;
    return this.compact ? select : html`<label class="field">${t("doc.folder")}${select}</label>`;
  }
}
customElements.define("phx-folder-pick", PhxFolderPick);
