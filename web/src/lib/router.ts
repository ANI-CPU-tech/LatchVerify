/**
 * Hash routes: #/, #/servers, #/review/<change id>, #/tools/<server id>, #/simulation, #/dev-tools, ... Hash routing works
 * the same under the Vite dev server and the built UI that `latch review --ui` serves. The Tools
 * and Audit pages keep their filters in a query after the path (#/audit?kind=call_blocked), so a
 * refresh or a shared link keeps them; other pages ignore a query.
 */
export type Query = Readonly<Record<string, string>>;

export type Route =
  | { page: "overview" }
  | { page: "servers" }
  | { page: "review"; id: string | null }
  | { page: "tools"; server: string | null; query?: Query }
  | { page: "audit"; query?: Query }
  | { page: "ci" }
  | { page: "simulation" }
  | { page: "devtools" }
  | { page: "settings" }
  | { page: "not-found"; path: string };

export type Page = Route["page"];

const SEGMENTS: Record<string, Page> = {
  "": "overview",
  servers: "servers",
  review: "review",
  tools: "tools",
  audit: "audit",
  "git-ci": "ci",
  simulation: "simulation",
  "dev-tools": "devtools",
  settings: "settings",
};

const decode = (part: string | undefined): string | null => {
  if (part === undefined || part === "") return null;
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
};

/** Parses location.hash. Unknown paths are a not-found route, never a crash. */
export function parseRoute(hash: string): Route {
  const full = hash.replace(/^#/, "").replace(/^\/+/, "");
  const mark = full.indexOf("?");
  const [path, search] = mark === -1 ? [full, ""] : [full.slice(0, mark), full.slice(mark + 1)];
  const [head = "", param, ...rest] = path.split("/");
  const page = SEGMENTS[head];
  if (page === undefined || rest.length > 0) return { page: "not-found", path: `/${path}` };
  if (page === "review") return { page, id: decode(param) };
  const query = parseQuery(search);
  if (page === "tools") return { page, server: decode(param), ...(query ? { query } : {}) };
  if (param !== undefined && param !== "") return { page: "not-found", path: `/${path}` };
  if (page === "audit" && query) return { page, query };
  return { page } as Route;
}

/** The non-empty parameters of a query string, or undefined when it has none. */
function parseQuery(search: string): Query | undefined {
  const entries = [...new URLSearchParams(search)].filter(([, value]) => value !== "");
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** The href for a route. */
export function href(route: Exclude<Route, { page: "not-found" }>): string {
  const head = Object.keys(SEGMENTS).find((key) => SEGMENTS[key] === route.page)!;
  const param = route.page === "review" ? route.id : route.page === "tools" ? route.server : null;
  const query = "query" in route && route.query ? Object.entries(route.query).filter(([, value]) => value !== "").sort(([a], [b]) => a.localeCompare(b)) : [];
  return `#/${head}${param ? `/${encodeURIComponent(param)}` : ""}${query.length > 0 ? `?${new URLSearchParams(query)}` : ""}`;
}
