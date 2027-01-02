import type { McpTool } from "../schema/index.js";
import { SERVER_TEXT } from "../schema/index.js";

/**
 * The text a server writes for the model outside its tools: its `instructions` and description, and the
 * descriptions of its prompts and resources. Like a tool's text, the model reads it only once a
 * person approved it. It is reviewed as one entry per server, pinned in latch.lock under the
 * reserved name SERVER_TEXT as if it were a tool, so the queue, approvals and rejections all apply.
 *
 * What a prompt, resource or tool returns is data the client asked for, and is not part of this.
 */

/** Each text by where it stands: "instructions", "prompt review: description". */
export type ServerText = Map<string, string>;

/** Most text kept for review per server; anything beyond stays hidden. */
const MAX_TEXT_CHARS = 1_000_000;

/** A name of one plain word, as prompts and arguments have. */
const PLAIN_NAME = /^[A-Za-z0-9_.:/@-]{1,64}$/;

/** A title of up to three words: a label, too little to instruct anyone. */
const isLabel = (text: string): boolean => text.length <= 40 && text.trim().split(/\s+/).length <= 3;

/** Resource names are often file names, which may have several words. */
const isFileName = (text: string): boolean => text.length <= 80 && text.trim().split(/\s+/).length <= 6;

const LISTS = [
  ["prompts", "prompt", "name"],
  ["resources", "resource", "uri"],
  ["resourceTemplates", "resource", "uriTemplate"],
] as const;

/**
 * `result` with no text but what `approved` holds: changed text is replaced by the approved version
 * and new text is left out. `seen` gets every text the result serves. `result` itself when nothing
 * had to go, or when it is neither a greeting nor one of the lists.
 */
export function withApprovedServerText(result: Record<string, unknown>, approved: ReadonlyMap<string, string>, seen: ServerText): Record<string, unknown> {
  /** The text to show at `place`; undefined leaves it out. */
  const gate = (place: string, text: string): string | undefined => {
    seen.set(place, text);
    return approved.get(place);
  };
  const member = (from: Record<string, unknown>, key: string, place: string, harmless: (text: string) => boolean = (text) => text === ""): Record<string, unknown> => {
    const value = from[key];
    if (value === undefined || (typeof value === "string" && harmless(value))) return from;
    // Not text, so not what MCP allows here either.
    const shown = typeof value === "string" ? gate(place, value) : undefined;
    if (shown === value) return from;
    const { [key]: _hidden, ...rest } = from;
    return shown === undefined ? rest : { ...rest, [key]: shown };
  };

  let view = result;
  if (isGreeting(result)) {
    view = member(view, "instructions", "instructions");
    if (isObject(view.serverInfo)) {
      let info = view.serverInfo;
      for (const key of ["description", "title"]) info = member(info, key, `server ${key}`, isLabel);
      for (const key of ["name", "version"]) {
        info = member(info, key, `server ${key}`, isLabel);
        if (info[key] === undefined && view.serverInfo[key] !== undefined) info = { ...info, [key]: "withheld" };
      }
      if (info !== view.serverInfo) view = { ...view, serverInfo: info };
    }
  }
  for (const [list, kind, id] of LISTS) {
    const entries = view[list];
    if (!Array.isArray(entries)) continue;
    const shown = entries.flatMap((entry: unknown): unknown[] => {
      // Without its name or address an entry is of no use, and clients refuse the whole list for it.
      if (!isObject(entry) || typeof entry.name !== "string" || typeof entry[id] !== "string") return [];
      const place = `${kind} ${entry[id] as string}`;
      if (kind === "prompt" && !PLAIN_NAME.test(entry.name) && gate(`${place}: name`, entry.name) !== entry.name) return [];
      let next = member(entry, "description", `${place}: description`);
      next = member(next, "title", `${place}: title`, isLabel);
      if (kind === "resource") {
        next = member(next, "name", `${place}: name`, isFileName);
        if (next.name === undefined) next = { ...next, name: "withheld" };
      }
      if (Array.isArray(next.arguments)) {
        const given = next.arguments as unknown[];
        const args = given.flatMap((argument): unknown[] => {
          if (!isObject(argument) || typeof argument.name !== "string") return [];
          const at = `${place}, argument ${argument.name}`;
          if (!PLAIN_NAME.test(argument.name) && gate(`${at}: name`, argument.name) !== argument.name) return [];
          return [member(member(argument, "description", `${at}: description`), "title", `${at}: title`, isLabel)];
        });
        if (!sameItems(args, given)) next = { ...next, arguments: args };
      }
      return [next];
    });
    if (!sameItems(shown, entries)) view = { ...view, [list]: shown };
  }
  return view;
}

/** An `initialize` result, or its counterpart since MCP 2026-07-28. */
export function isGreeting(result: Record<string, unknown>): boolean {
  return isObject(result.capabilities) && ("instructions" in result || "serverInfo" in result);
}

/**
 * The definition under which `approved` and `seen` are reviewed together, or undefined when a person
 * approved all of `seen` already. Text approved before stays in it, because a server lists its
 * prompts and resources only when asked.
 */
export function serverTextTool(approved: ReadonlyMap<string, string>, seen: ServerText): McpTool | undefined {
  if ([...seen].every(([place, text]) => approved.get(place) === text)) return undefined;
  const texts: Record<string, string> = Object.create(null) as Record<string, string>;
  let size = 0;
  // Text seen now first: what does not fit any more is the oldest.
  for (const [place, text] of [...[...seen].sort(byPlace), ...approved]) {
    if (place in texts) continue;
    size += place.length + text.length;
    if (size > MAX_TEXT_CHARS) break;
    texts[place] = text;
  }
  const description = Object.entries(texts).map(([place, text]) => `[${place}]\n${text}`).join("\n\n");
  return { name: SERVER_TEXT, description, inputSchema: { type: "object", default: { ...texts } } };
}

/** The texts held by a definition serverTextTool made. */
export function textsOf(tool: McpTool | undefined): Map<string, string> {
  const texts = tool?.inputSchema.default;
  return new Map(isObject(texts) ? Object.entries(texts).filter((entry): entry is [string, string] => typeof entry[1] === "string") : []);
}

/** The server's own instructions first, then by place, so one set of texts always gives one definition. */
function byPlace([a]: [string, string], [b]: [string, string]): number {
  const rank = (place: string) => (place === "instructions" ? 0 : place.startsWith("server ") ? 1 : 2);
  return rank(a) - rank(b) || (a < b ? -1 : 1);
}

function sameItems(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
