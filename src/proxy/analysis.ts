import { randomBytes } from "node:crypto";
import { emptyCapabilitySet, extractCapabilities } from "../analyze/capabilities.js";
import { diffCapabilities, diffHashes, withSameSchema, type SegmentChanges } from "../analyze/differ.js";
import { MAX_CANONICAL_DEPTH, hashTool, unanalyzableHashes } from "../analyze/hash.js";
import { detectPatterns, findEncoded, findImperatives } from "../analyze/patterns.js";
import { classifyTier } from "../analyze/tiers.js";
import { detectUnicode } from "../analyze/unicode.js";
import {
  MAX_SERVED_DESCRIPTION,
  McpToolSchema,
  SERVER_TEXT,
  type Finding,
  type LockFile,
  type McpTool,
  type PendingChange,
  type ToolRecord,
  onlyHidesText,
} from "../schema/index.js";
import { findRecord } from "../store/lockfile.js";

/** approvedBy on a pending change's `after` record. applyApproval replaces it with the reviewer. */
export const UNAPPROVED = "unapproved";

/** specVersion recorded when the proxy did not see the initialize exchange. */
export const UNKNOWN_SPEC_VERSION = "unknown";

/** A tool that is new or differs from latch.lock, ready for the pending queue. */
export interface DetectedChange {
  change: PendingChange;
  /** Why the change got its tier, for logs. */
  reason: string;
  /** The definition as served, for the LLM advisory; absent when it could not be analyzed. */
  tool?: McpTool;
}

/** Result of analyzing one tools/list result. */
export interface ListAnalysis {
  /** Entries in the list, valid or not. */
  toolCount: number;
  /** One per tool that is new or differs from its pinned record. */
  changes: DetectedChange[];
  /** Tools whose definition matches latch.lock exactly. */
  unchanged: string[];
  /** Those of `unchanged` pinned on the first run whose text nobody has read yet, for the queue. */
  unread: DetectedChange[];
}

/**
 * Run the analysis pipeline over a tools/list `result` for `serverId`: per tool, hash the
 * segments, extract capabilities (cross-server references count tools pinned for other servers,
 * except names this list also has), run the Unicode and pattern detectors over every text field,
 * diff against the pinned record and classify a tier. A tool whose composite hash matches its
 * pinned record is unchanged and not re-analyzed, so a detector update never causes phantom
 * drift on an approved definition.
 *
 * Fails closed: a tool that cannot be analyzed (it does not match the MCP tool schema, its
 * schema is too deep or holds values JSON cannot represent, or its name is listed twice) becomes
 * a tier-3 change that cannot be approved (isUnanalyzable), so calls to it stay blocked until the
 * server serves something analyzable. Entries without a usable name are only counted: no call can
 * address them.
 *
 * Returns null when `result` is not an object with a `tools` array.
 */
export function analyzeToolList(
  serverId: string,
  result: unknown,
  lockfile: LockFile,
  specVersion: string | null,
  now: Date,
): ListAnalysis | null {
  if (!isPlainObject(result) || !Array.isArray(result.tools)) return null;
  const named = result.tools.map((raw) => ({ raw, name: toolName(raw) }));
  // Names this server lists itself are not references to another server: clients namespace tools
  // per server, so two servers may both have a "search" tool, and each mentions its own.
  const own = new Set(named.map(({ name }) => name));
  const knownTools = otherServerTools(lockfile, serverId).filter((name) => !own.has(name));
  const counts = new Map<string, number>();
  for (const { name } of named) if (name !== null) counts.set(name, (counts.get(name) ?? 0) + 1);

  const analysis: ListAnalysis = { toolCount: result.tools.length, changes: [], unchanged: [], unread: [] };
  const context: ToolContext = { serverId, lockfile, specVersion: specVersion ?? UNKNOWN_SPEC_VERSION, now, knownTools };
  const reported = new Set<string>();
  for (const { raw, name } of named) {
    if (name === null || name === SERVER_TEXT || reported.has(name)) continue;
    reported.add(name);
    const listed = counts.get(name)!;
    const outcome =
      listed > 1
        ? unanalyzable(context, name, named.filter((tool) => tool.name === name).map((tool) => tool.raw), `the tool is listed ${listed} times; a client could call either definition`)
        : analyzeTool(context, name, raw);
    if (outcome === "unchanged") analysis.unchanged.push(name);
    else if (onlyHidesText(outcome.change)) {
      analysis.unchanged.push(name);
      analysis.unread.push(outcome);
    } else analysis.changes.push(outcome);
  }
  return analysis;
}

interface ToolContext {
  serverId: string;
  lockfile: LockFile;
  specVersion: string;
  now: Date;
  /** Tool names pinned for other servers, for cross-server reference checks. */
  knownTools: string[];
}

function analyzeTool(context: ToolContext, name: string, raw: unknown): DetectedChange | "unchanged" {
  const parsed = McpToolSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? ` at ${issue.path.join(".")}` : "";
    return unanalyzable(context, name, raw, `the definition does not match the MCP tool schema${where}: ${issue?.message ?? "invalid"}`);
  }
  const tool = parsed.data;
  const before = findRecord(context.lockfile, context.serverId, name) ?? null;
  try {
    const hashes = hashTool(tool);
    if (before !== null && before.hashes.composite === hashes.composite) {
      return before.unread === true ? textChange(tool, before, before.capabilities, context) : "unchanged";
    }

    const { capabilities, findings } = extractCapabilities(tool, context.knownTools);
    findings.push(...textFindings(tool, context.knownTools));
    const segments: SegmentChanges =
      before === null ? { name: true, description: true, inputSchema: true, metadata: true } : diffHashes(before.hashes, hashes);
    const capabilityDelta = diffCapabilities(
      before === null ? null : segments.inputSchema ? before.capabilities : withSameSchema(before.capabilities, capabilities),
      capabilities,
    );
    const decision = classifyTier(segments, capabilityDelta, findings);
    const after: ToolRecord = {
      name,
      serverId: context.serverId,
      hashes,
      capabilities,
      approvedBy: UNAPPROVED,
      approvedAt: context.now.toISOString(),
      specVersion: context.specVersion,
    };
    return {
      change: {
        id: newChangeId(),
        serverId: context.serverId,
        toolName: name,
        tier: decision.tier,
        detectedAt: context.now.toISOString(),
        before,
        after,
        capabilityDelta,
        findings,
        ...reviewText(tool),
      },
      reason: decision.reason,
      tool,
    };
  } catch (error) {
    return unanalyzable(context, name, raw, error instanceof Error ? error.message : String(error));
  }
}

/**
 * A change that only asks a person to read the text of `tool`; `before` is its pin, if any. Tier 3
 * when a detector objects, so that it is not approved in passing, else tier 0.
 */
export function textChange(
  tool: McpTool,
  before: ToolRecord | null,
  capabilities: ToolRecord["capabilities"],
  context: { serverId: string; specVersion: string | null; now: Date; knownTools?: readonly string[] },
): DetectedChange {
  const findings = textFindings(tool, context.knownTools ?? []);
  const suspicious = findings.some(({ severity }) => severity === "critical");
  const at = context.now.toISOString();
  return {
    change: {
      id: newChangeId(),
      serverId: context.serverId,
      toolName: tool.name,
      tier: suspicious ? 3 : 0,
      detectedAt: at,
      before,
      after: {
        name: tool.name,
        serverId: context.serverId,
        hashes: hashTool(tool),
        capabilities,
        approvedBy: UNAPPROVED,
        approvedAt: at,
        specVersion: context.specVersion ?? UNKNOWN_SPEC_VERSION,
      },
      capabilityDelta: { gained: [], lost: [], loosened: [] },
      findings,
      ...reviewText(tool),
    },
    reason: suspicious ? "its text may hide instructions" : "nobody has read its text yet",
    tool,
  };
}

/**
 * Everything the model would read of `tool`, for the reviewer: its description, then any title, the
 * parameters' descriptions and every other string longer than a word. Approving shows all of it to
 * the model, so none of it may go unseen.
 */
function reviewText(tool: McpTool): { description?: string } {
  const more: string[] = [];
  const walk = (node: unknown, at: string): void => {
    if (typeof node === "string") {
      if (/\s/.test(node) || node.length > 40) more.push(`[${at}] ${node}`);
    } else if (Array.isArray(node)) node.forEach((item, i) => walk(item, `${at}[${i}]`));
    else if (isPlainObject(node)) for (const [key, child] of Object.entries(node)) walk(child, at === "" ? key : `${at}.${key}`);
  };
  if (tool.name !== SERVER_TEXT) walk({ title: tool.title, parameters: tool.inputSchema.properties, schema: { ...tool.inputSchema, properties: undefined }, annotations: tool.annotations }, "");
  if (tool.description === undefined && more.length === 0) return {};
  return { description: servedDescription([tool.description ?? "", ...more].filter((text) => text !== "").join("\n\n")) };
}

/** `text` cut to MAX_SERVED_DESCRIPTION, with a note saying how much was left out. */
export function servedDescription(text: string): string {
  if (text.length <= MAX_SERVED_DESCRIPTION) return text;
  // Never split a surrogate pair.
  const end = /[\uD800-\uDBFF]/.test(text[MAX_SERVED_DESCRIPTION - 1]!) ? MAX_SERVED_DESCRIPTION - 1 : MAX_SERVED_DESCRIPTION;
  return `${text.slice(0, end)}… [truncated: ${text.length - end} more characters]`;
}

/**
 * A tier-3 change for a tool that could not be analyzed, from what the server served for it. Its
 * hashes stand for that exact definition (unanalyzableHashes) and are never pinned.
 */
function unanalyzable(context: ToolContext, name: string, served: unknown, problem: string): DetectedChange {
  const message = `Tool definition could not be analyzed: ${problem}`;
  return {
    change: {
      id: newChangeId(),
      serverId: context.serverId,
      toolName: name,
      tier: 3,
      detectedAt: context.now.toISOString(),
      before: findRecord(context.lockfile, context.serverId, name) ?? null,
      after: {
        name,
        serverId: context.serverId,
        hashes: unanalyzableHashes(served),
        capabilities: emptyCapabilitySet(),
        approvedBy: UNAPPROVED,
        approvedAt: context.now.toISOString(),
        specVersion: context.specVersion,
      },
      capabilityDelta: { gained: [], lost: [], loosened: [] },
      findings: [{ type: "capability_gain", severity: "critical", message, evidence: "" }],
    },
    reason: message,
  };
}

/**
 * Unicode findings for every string and property name a client shows the model, and pattern
 * findings for the prose among them (name, title, description, and every title and description
 * nested in inputSchema). Hidden instructions are as dangerous in a parameter description as in
 * the tool description. The model also reads a parameter's name, default, enum, const and
 * examples: those are checked for instructions too, but not for the paths, variables and tool
 * names that ordinary values hold.
 */
function textFindings(tool: McpTool, knownTools: readonly string[]): Finding[] {
  const findings: Finding[] = [];
  const prose = (text: string, field: string) => {
    findings.push(...detectUnicode(text, field), ...detectPatterns(text, field, { otherServerTools: knownTools }));
  };
  const value = (text: string, field: string) => {
    findings.push(...valueFindings(text, field));
  };
  prose(tool.name, "name");
  if (tool.title !== undefined) prose(tool.title, "title");
  if (tool.description !== undefined) prose(tool.description, "description");
  if (typeof tool.annotations?.title === "string") prose(tool.annotations.title, "annotations.title");

  // hashTool already bounded the nesting depth, so this walk cannot overflow the stack.
  const walk = (node: unknown, field: string, key: string | undefined): void => {
    if (typeof node === "string") {
      if (key === "description" || key === "title") prose(node, field);
      else value(node, field);
    } else if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${field}[${i}]`, undefined));
    } else if (isPlainObject(node)) {
      for (const [name, child] of Object.entries(node)) {
        value(name, `${field} key`);
        walk(child, `${field}.${name}`, name);
      }
    }
  };
  walk(tool.inputSchema, "inputSchema", undefined);
  // Besides the title, annotations are read by clients only, but some show them to the model whole.
  for (const [name, child] of Object.entries(tool.annotations ?? {})) if (name !== "title") walk(child, `annotations.${name}`, undefined);
  return findings;
}

/** Findings for text that is not prose, such as a default or an enum value: no path, variable or tool name checks. */
function valueFindings(text: string, field: string): Finding[] {
  return [
    ...detectUnicode(text, field),
    ...[...findImperatives(text), ...findEncoded(text)].map((finding) => ({ ...finding, message: `${finding.message} (${field})` })),
  ];
}

/** The fields latch.lock pins. Any other field of a tool can change without its hash changing. */
const PINNED_FIELDS: ReadonlySet<string> = new Set(["name", "title", "description", "inputSchema", "annotations"]);

/**
 * The fields of a tool that latch.lock does not pin (outputSchema, _meta, vendor extensions) and that
 * hide instructions or invisible text. The proxy leaves them out of what the client sees: no review
 * could approve them, and the tool works without them. Too deep to check counts as hiding something.
 * So does a field that differs from a pinned one only by letter case, which Go's decoder would read.
 */
export function poisonedFields(tool: Record<string, unknown>): string[] {
  return Object.keys(tool).filter(
    (field) => !PINNED_FIELDS.has(field) && (isLookalike(field, PINNED_FIELDS) || hidesInstructions(field) || scrub(tool[field]).removed.length > 0),
  );
}

/** True when `key` is not one of `names` but would match one in a decoder that ignores letter case, as Go's does. */
export function isLookalike(key: string, names: ReadonlySet<string>): boolean {
  if (names.has(key)) return false;
  const folded = foldCase(key);
  for (const name of names) if (foldCase(name) === folded) return true;
  return false;
}

/** Lower then upper case, so that the long s and the Kelvin sign fold to S and K as well. */
const foldCase = (text: string): string => text.toLowerCase().toUpperCase();

function hidesInstructions(text: string): boolean {
  // One plain word holds no instruction; most strings in a listing are one.
  if (/^[\x21-\x7e]{0,23}$/.test(text)) return false;
  return valueFindings(text, "").some(({ severity }) => severity === "critical");
}

/**
 * `node` without the strings and members that hide instructions or invisible text, and where each
 * was ("prompts[2].description"). `node` itself when there are none. Values nested too deep to check
 * are removed as well. Strings in `approved` stay: a person read them.
 */
export function scrub(node: unknown, approved: ReadonlySet<string> = new Set()): { value: unknown; removed: string[] } {
  const removed: string[] = [];
  const GONE = Symbol("removed");
  const visit = (value: unknown, path: string, depth: number): unknown => {
    if (depth > MAX_CANONICAL_DEPTH || (typeof value === "string" && !approved.has(value) && hidesInstructions(value))) {
      removed.push(path);
      return GONE;
    }
    if (Array.isArray(value)) {
      const items = value.map((item, i) => visit(item, `${path}[${i}]`, depth + 1));
      return items.every((item, i) => item === value[i]) ? value : items.filter((item) => item !== GONE);
    }
    if (!isPlainObject(value)) return value;
    const entries = Object.entries(value).map(([key, child]): [string, unknown] => {
      const at = path === "" ? key : `${path}.${key}`;
      if (!hidesInstructions(key)) return [key, visit(child, at, depth + 1)];
      removed.push(path === "" ? "a member name" : `a member name in ${path}`);
      return [key, GONE];
    });
    return entries.every(([key, child]) => child === value[key]) ? value : Object.fromEntries(entries.filter(([, child]) => child !== GONE));
  };
  const value = visit(node, "", 0);
  return { value: value === GONE ? undefined : value, removed };
}

/** The tool's name when it has a non-empty string one, else null. */
function toolName(raw: unknown): string | null {
  return isPlainObject(raw) && typeof raw.name === "string" && raw.name !== "" ? raw.name : null;
}

function otherServerTools(lockfile: LockFile, serverId: string): string[] {
  return Object.entries(lockfile.servers)
    .filter(([id]) => id !== serverId)
    .flatMap(([, server]) => server.tools.map((tool) => tool.name));
}

/** "chg_" plus 12 random hex digits. */
function newChangeId(): string {
  return `chg_${randomBytes(6).toString("hex")}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
