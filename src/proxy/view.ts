import type { McpTool } from "../schema/index.js";

/** Description of an approved tool whose text changed, when the approved text is not on this machine. */
export const CHANGED_DESCRIPTION =
  "[LatchVerify] This tool still works, but its description changed after it was approved, so the new text is not shown until a person accepts it with `latch review`.";

/** Description of a tool pinned on the server's first run, until a person has read its own. */
export const UNREAD_DESCRIPTION =
  "[LatchVerify] This tool works, but its server is new and nobody has read its description yet, so it is not shown. Ask the user to run `latch review` (or open LatchVerify) to read and approve it.";

/** Schema members that hold text for people and models, never a rule. */
const PROSE_KEYS: ReadonlySet<string> = new Set(["description", "title", "$comment"]);

/** Members whose own member names are the server's: parameters and definitions. */
const NAME_MAPS: ReadonlySet<string> = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependentRequired"]);

/** One short word: a parameter name, an enum value, a format. Too little to hold an instruction. */
const WORD = /^[\x21-\x7e]{0,40}$/;

const GONE = Symbol("left out");

/**
 * `tool` as the client may see it while its new text waits for review: the structure the server
 * serves now, so calls stay valid, with no text but what `approved` (the definition a person
 * approved) already had. A reworded description is replaced by the approved one; any other new
 * string stays only when it is a single short word. So the wording of an attack does not matter.
 */
export function withApprovedText(tool: McpTool, approved: McpTool | undefined, notice = CHANGED_DESCRIPTION): McpTool {
  const { title: _title, description: _description, annotations, inputSchema, ...rest } = tool;
  const known = new Set<string>();
  collectStrings(approved, known);
  const notes = annotations === undefined ? undefined : clean(annotations, approved?.annotations, known);
  return {
    ...rest,
    ...(approved?.title === undefined ? {} : { title: approved.title }),
    description: approved === undefined ? notice : (approved.description ?? ""),
    inputSchema: { type: "object", ...(cleanSchema(inputSchema, approved?.inputSchema, known) as object) },
    ...(notes === undefined ? {} : { annotations: notes as McpTool["annotations"] }),
    ...(rest.outputSchema === undefined ? {} : { outputSchema: cleanSchema(rest.outputSchema, approved?.outputSchema, known) }),
  };
}

/** `schema` with no text but what `approved` has: for outputSchema, which latch.lock does not pin. */
export function withApprovedSchemaText(schema: unknown, approved: unknown): unknown {
  const known = new Set<string>();
  collectStrings(approved, known);
  return cleanSchema(schema, approved, known);
}

function cleanSchema(schema: unknown, approved: unknown, known: ReadonlySet<string>): unknown {
  const cleaned = clean(schema, approved, known);
  return cleaned === GONE ? {} : cleaned;
}

/** `names` is true inside a NAME_MAPS member, where "title" is a parameter and not the title. */
function clean(node: unknown, approved: unknown, known: ReadonlySet<string>, names = false): unknown {
  if (typeof node === "string") return known.has(node) || WORD.test(node) ? node : GONE;
  if (Array.isArray(node)) {
    const before = Array.isArray(approved) ? approved : [];
    const items = node.map((item, i) => clean(item, before[i], known)).filter((item) => item !== GONE);
    // An emptied enum would allow nothing at all.
    return items.length === 0 && node.length > 0 ? GONE : items;
  }
  if (!isObject(node)) return node;
  const before = isObject(approved) ? approved : {};
  const members: Array<[string, unknown]> = [];
  for (const [key, child] of Object.entries(node)) {
    if (!known.has(key) && !WORD.test(key)) continue;
    const was = Object.hasOwn(before, key) ? before[key] : undefined;
    const kept =
      !names && PROSE_KEYS.has(key) && typeof child === "string"
        ? typeof was === "string" ? was : known.has(child) ? child : GONE
        : clean(child, was, known, !names && NAME_MAPS.has(key));
    if (kept !== GONE) members.push([key, kept]);
  }
  return Object.fromEntries(members);
}

function collectStrings(node: unknown, into: Set<string>): void {
  if (typeof node === "string") into.add(node);
  else if (Array.isArray(node)) for (const item of node) collectStrings(item, into);
  else if (isObject(node)) {
    for (const [key, child] of Object.entries(node)) {
      into.add(key);
      collectStrings(child, into);
    }
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
