import { t } from "./i18n";

/** Human-readable description of a manifest permission. */
export function permLabel(perm: string): string {
  const [area, action, rest] = perm.split(":", 3);
  if (area === "net" && action === "fetch" && rest === "config") return t("perm.net_fetch_config");
  if (area === "net" && action === "fetch") return t("perm.net_fetch", { host: rest ?? "" });
  if (area === "secrets") return t("perm.secret", { name: action ?? "" });
  if (area === "ai" && action === "use") return t("perm.ai_use");
  if (perm === "graph:link") return t("perm.graph_link");
  if (perm === "notify:send") return t("perm.notify_send");
  if (area === "docs" && action === "write" && rest) return t("perm.docs_write_only", { types: rest.split(",").join(", ") });
  const what = t(`perm.area.${area}` as never);
  if (rest) return t(`perm.${action}_only` as never, { area: what, kinds: rest.split(",").join(", ") });
  return t(`perm.${action}` as never, { area: what });
}

/** What a permission lets a plugin do, for grouping: read, change, or reach the network, secrets and the AI. */
export function permKind(perm: string): "read" | "write" | "net" {
  const [area, action] = perm.split(":", 2);
  if (area === "net" || area === "secrets" || area === "ai") return "net";
  return action === "read" ? "read" : "write";
}
