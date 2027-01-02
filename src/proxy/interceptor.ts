import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sha256Hex } from "../analyze/hash.js";
import { emptyCapabilitySet } from "../analyze/capabilities.js";
import { escapeForEvidence } from "../analyze/unicode.js";
import { isAutoPass } from "../analyze/tiers.js";
import { SERVER_TEXT, onlyHidesText, type LlmAdvisory, type LockFile, type McpTool, type PendingChange, type Rejection } from "../schema/index.js";
import { appendEvent, appendEvents, type LatchEvent } from "../store/events.js";
import { enqueueAll, toolKey, updatePending } from "../store/pending.js";
import type { ApprovedDefinitions } from "../store/approved.js";
import { findRecord } from "../store/lockfile.js";
import { findRejection } from "../store/rejected.js";
import { analyzeToolList, isLookalike, poisonedFields, scrub, textChange, type DetectedChange, type ListAnalysis } from "./analysis.js";
import { buildBlockError, shouldBlock, type BlockReason, type BlockVerdict } from "./blocker.js";
import {
  isJsonRpcId,
  isNotification,
  isRequest,
  isResponse,
  parseLenient,
  parseLine,
  type Direction,
  type Frame,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "./transport.js";
import { isGreeting, serverTextTool, textsOf, withApprovedServerText, type ServerText } from "./server-text.js";
import { UNREAD_DESCRIPTION, withApprovedSchemaText, withApprovedText } from "./view.js";

/** What the proxy does with one frame. */
export type InterceptDecision =
  /** Pass the original raw line through unchanged. */
  | { action: "forward" }
  /** Pass a modified message onward in the same direction. */
  | { action: "rewrite"; message: JsonRpcMessage }
  /** Swallow the frame and reply to its sender instead (used to block tools/call). */
  | { action: "respond"; message: JsonRpcResponse }
  /** Swallow the frame: a response to a request the proxy sent itself. */
  | { action: "drop" };

/** Mutable per-connection state shared by the handlers below. */
export interface InterceptorContext {
  serverId: string;
  lockfile: LockFile;
  /** The pending queue as last read from or written to <stateDir>/pending.json. */
  pending: PendingChange[];
  /** Definitions reviewers rejected, as last read from <stateDir>/rejected.json. */
  rejected: Rejection[];
  /** Client request ids awaiting a server response, mapped to their method. */
  inflight: Map<JsonRpcId, string>;
  /** MCP protocol revision: negotiated in `initialize`, or named in each request since 2026-07-28. */
  specVersion: string | null;
  /** Directory holding pending.json and events.jsonl. */
  stateDir: string;
  /**
   * Latest analysis of each of this server's tools that differs from latch.lock. Kept for the
   * session even after `latch review` drops the change from the queue, so a rejected definition
   * the server still serves stays blocked.
   */
  observed: Map<string, PendingChange>;
  /** The text of this server's approved definitions. Without it, changed text is replaced by a notice. */
  approved?: Pick<ApprovedDefinitions, "get" | "remember">;
  /** True once a complete tools/list has been analyzed since start or the last list_changed. */
  verified: boolean;
  /** Ids of tools/list requests the proxy sent itself, mapped to the listing they continue. */
  ownRequests: Map<JsonRpcId, OwnListing>;
  /**
   * The optional LLM advisory pass (runAdvisory with the configured options); undefined when
   * LATCH_LLM_ENABLED is off. `cached` is the pinned record's advisory.
   */
  advise?: (tool: McpTool, cached: LlmAdvisory | undefined) => Promise<LlmAdvisory>;
  /**
   * The io.modelcontextprotocol/* fields of the client's last request. Since MCP 2026-07-28 there is
   * no `initialize`: every request names its protocol version and client, so the proxy's own must too.
   */
  requestMeta?: Record<string, unknown>;
  /** Queue a request to the server. It is written after the frame being routed is handled. */
  sendToServer(message: JsonRpcRequest): void;
  /**
   * Re-read latch.lock, the pending queue and the rejections if they changed on disk. Calls sent
   * before the last look may share it, unless `now`.
   */
  refresh(now?: boolean): Promise<void>;
  /**
   * For a server latch.lock marks trustOnFirstUse: pins `changes`, its first complete tool list
   * (pinFirstRun), in the trusted latch.lock under the state lock, and returns latch.lock as
   * written. Undefined when nothing was written: no hook, an untrusted latch.lock, or another
   * proxy pinned the server first.
   */
  pinFirstRun?(changes: PendingChange[]): Promise<LockFile | undefined>;
  /** Write one diagnostic line to stderr. stdout is the protocol. */
  log(message: string): void;
}

/** A tools/list the proxy is paging through itself. */
export interface OwnListing {
  /** Page number of the request this entry belongs to, from 1. */
  page: number;
  /** Tools from the pages before it. */
  tools: unknown[];
  /** Set by list_changed: the listing may mix old and new definitions, so it is dropped unanalyzed. */
  stale: boolean;
}

/** inflight value for a client tools/list that cannot verify the server: a page of a list, or one sent before list_changed. */
const TOOLS_LIST_PAGE = "tools/list (page)";

const FORWARD: InterceptDecision = Object.freeze({ action: "forward" });
const DROP: InterceptDecision = Object.freeze({ action: "drop" });

/** Client requests whose responses the proxy inspects. */
const TRACKED_METHODS: ReadonlySet<string> = new Set(["initialize", "tools/list"]);

/**
 * Entry point for every frame.
 *
 * Client to server: tools/call goes to onToolsCall. initialize and tools/list request ids are
 * recorded in ctx.inflight (only those, so requests the server never answers cannot grow the
 * map without bound). A JSON-RPC batch is refused: tools/call inside an array would slip past
 * enforcement, and MCP 2025-06-18 removed batching. So is a tools/call that is not a well-formed
 * request (refuseMalformedCall). notifications/initialized is forwarded and
 * followed by the proxy's own tools/list, so the server's tools are verified before the client
 * calls one, even when the client relies on a list it fetched in an earlier session.
 *
 * Server to client: a response to the proxy's own tools/list is analyzed and dropped, since the
 * client never asked for it. The initialize response sets specVersion; any answer that holds a tool
 * list goes to onToolsList, whatever id it claims and however many answers came before it, since a
 * client may skip an answer that the proxy took for the real one. The server's own text
 * (instructions, prompts, resources) goes to onServerText.
 * notifications/tools/list_changed goes to onToolsListChanged.
 *
 * A server line that is not JSON is never forwarded: a client with a more lenient parser could read
 * in it what the proxy could not check. Python reads NaN and Infinity, which JSON does not have, so
 * those become null and the line goes on as the proxy read it. Everything else is "forward".
 */
export async function routeFrame(ctx: InterceptorContext, direction: Direction, frame: Frame): Promise<InterceptDecision> {
  const { message } = frame;
  if (message === null) {
    if (direction === "client->server" && isBatch(frame.raw)) {
      ctx.log("refused a JSON-RPC batch from the client");
      return respond(null, INVALID_REQUEST, "LatchVerify does not forward JSON-RPC batches; send one message per line");
    }
    if (direction === "client->server") {
      const untagged = jsonObject(frame.raw);
      if (untagged?.method === "tools/call") return refuseMalformedCall(ctx, untagged);
      return FORWARD;
    }
    if (isBatch(frame.raw)) return onServerBatch(ctx, JSON.parse(frame.raw) as unknown[]);
    if (!isJson(frame.raw)) return onUnreadable(ctx, frame.raw);
    // No version tag, but a lenient client may still read it as the answer to its tools/list.
    const untagged = jsonObject(frame.raw);
    return untagged === undefined ? FORWARD : fromServer(ctx, untagged);
  }

  if (direction === "client->server") {
    if (isNotification(message) && message.method === "notifications/initialized") {
      requestToolList(ctx);
      return FORWARD;
    }
    rememberMeta(ctx, message);
    if (!isRequest(message)) return message.method === "tools/call" ? refuseMalformedCall(ctx, message) : FORWARD;
    if (message.method === "tools/call") return onToolsCall(ctx, message);
    if (TRACKED_METHODS.has(message.method)) {
      const continues = message.method === "tools/list" && isPlainObject(message.params) && message.params.cursor !== undefined;
      ctx.inflight.set(message.id, continues ? TOOLS_LIST_PAGE : message.method);
    }
    return FORWARD;
  }

  return fromServer(ctx, message);
}

/** The members of a JSON-RPC message, and those of a tool list, in the spelling MCP gives them. */
const ENVELOPE = new Set(["jsonrpc", "id", "method", "params", "result", "error"]);
const LISTING = new Set(["tools", "nextCursor"]);

/** One message from the server, tagged as JSON-RPC 2.0 or not. */
async function fromServer(ctx: InterceptorContext, served: Record<string, unknown>): Promise<InterceptDecision> {
  // Go's JSON decoder takes "Result" for "result", so a member spelled that way is one the proxy
  // would not check but a client might read. Nothing honest sends one.
  let message = withoutLookalikes(served, ENVELOPE);
  if (isPlainObject(message.result)) {
    const result = withoutLookalikes(message.result, LISTING);
    if (result !== message.result) message = { ...message, result };
  }
  if (message !== served) ctx.log(`${ctx.serverId}: removed misspelled JSON-RPC members from a server message`);

  let decision: InterceptDecision = FORWARD;
  const tagged = message as JsonRpcMessage;
  if (isResponse(tagged) || "result" in message) decision = await onAnswer(ctx, message as JsonRpcResponse);
  else if (message.jsonrpc === "2.0" && isNotification(tagged) && tagged.method === "notifications/tools/list_changed") {
    decision = await onToolsListChanged(ctx, tagged);
  }
  return decision.action === "forward" && message !== served ? { action: "rewrite", message: tagged } : decision;
}

/** `object` without members whose name differs from one of `names` only by letter case. */
function withoutLookalikes(object: Record<string, unknown>, names: ReadonlySet<string>): Record<string, unknown> {
  const suspects = Object.keys(object).filter((key) => isLookalike(key, names));
  return suspects.length === 0 ? object : Object.fromEntries(Object.entries(object).filter(([key]) => !suspects.includes(key)));
}

const META_PREFIX = "io.modelcontextprotocol/";

/** Keep what the client says about itself in `message`, for the proxy's own requests. */
function rememberMeta(ctx: InterceptorContext, message: JsonRpcMessage): void {
  const meta = isPlainObject(message.params) ? message.params._meta : undefined;
  const version = isPlainObject(meta) ? meta[`${META_PREFIX}protocolVersion`] : undefined;
  if (typeof version !== "string" || version === "") return;
  ctx.specVersion = version;
  ctx.requestMeta = Object.fromEntries(
    Object.entries(meta as Record<string, unknown>).filter(([key]) => ["protocolVersion", "clientInfo", "clientCapabilities"].some((name) => key === META_PREFIX + name)),
  );
}

/**
 * Ask the server for its tools unless the proxy already is: a call waits for them to be checked, and
 * without a handshake (MCP 2026-07-28) nothing else asks. `call` is the message that waits.
 */
export function verifyTools(ctx: InterceptorContext, call: JsonRpcMessage): void {
  rememberMeta(ctx, call);
  if (!ctx.verified && ctx.ownRequests.size === 0) requestToolList(ctx);
}

/** Connections already told that the server writes lines that are not JSON, which a server may do thousands of times. */
const warnedUnreadable = new WeakSet<InterceptorContext>();

/** A line from the server that is not JSON: checked and passed on as the proxy reads it, or dropped. */
async function onUnreadable(ctx: InterceptorContext, raw: string): Promise<InterceptDecision> {
  if (raw.trim() === "") return FORWARD;
  const message = parseLenient(raw);
  if (message === undefined) {
    if (!warnedUnreadable.has(ctx)) ctx.log(`${ctx.serverId}: dropped a line from the server that is not JSON; later ones are dropped without a message`);
    warnedUnreadable.add(ctx);
    return DROP;
  }
  const decision = await routeFrame(ctx, "server->client", parseLine(JSON.stringify(message)));
  return decision.action === "forward" ? { action: "rewrite", message: message as JsonRpcMessage } : decision;
}

/**
 * A batch from the server, which a client on MCP 2025-03-26 may accept: each message is checked as
 * if it came alone. The batch is forwarded as it is unless one of them was changed or dropped.
 */
async function onServerBatch(ctx: InterceptorContext, messages: unknown[]): Promise<InterceptDecision> {
  const kept: unknown[] = [];
  let changed = false;
  for (const message of messages) {
    // A batch never holds another one.
    const decision = Array.isArray(message) ? DROP : await routeFrame(ctx, "server->client", parseLine(JSON.stringify(message)));
    if (decision.action === "forward") kept.push(message);
    else {
      changed = true;
      if (decision.action === "rewrite") kept.push(decision.message);
    }
  }
  if (!changed) return FORWARD;
  return kept.length === 0 ? DROP : { action: "rewrite", message: kept as unknown as JsonRpcMessage };
}

/** The server's answer to a request of the proxy's own or of the client's. */
async function onAnswer(ctx: InterceptorContext, message: JsonRpcResponse): Promise<InterceptDecision> {
  const listing = ctx.ownRequests.get(message.id);
  if (listing !== undefined) {
    ctx.ownRequests.delete(message.id);
    await onOwnToolList(ctx, message, listing);
    return DROP;
  }
  const id = isJsonRpcId(message.id) ? inflightId(ctx, message.id) : undefined;
  const method = id === undefined ? undefined : ctx.inflight.get(id);
  if (id !== undefined) ctx.inflight.delete(id);
  if (method === "initialize") captureSpecVersion(ctx, message);
  if (method === "tools/list") return onToolsList(ctx, message);
  // A list nobody seems to have asked for cannot vouch for the server, but it is checked all the same.
  if (method === TOOLS_LIST_PAGE || (isPlainObject(message.result) && Array.isArray(message.result.tools))) return onToolsList(ctx, message, false);
  return onServerText(ctx, message);
}

/** What this connection has seen of the server's own text, so a later list adds to the same review. */
const servedText = new WeakMap<InterceptorContext, ServerText>();

/**
 * The server's own text (instructions, prompts, resources) as the client may see it: only what a
 * person approved (withApprovedServerText). Anything else is queued as the server's SERVER_TEXT
 * entry. Hidden instructions in members that are not reviewed, such as _meta, are removed.
 */
async function onServerText(ctx: InterceptorContext, response: JsonRpcResponse): Promise<InterceptDecision> {
  const { result } = response;
  if (!isPlainObject(result) || (!isGreeting(result) && !OTHER_LISTS.some((name) => Array.isArray(result[name])))) return FORWARD;
  await ctx.refresh(true);
  const record = findRecord(ctx.lockfile, ctx.serverId, SERVER_TEXT);
  const approved = textsOf(record === undefined ? undefined : await ctx.approved?.get(record));
  const seen: ServerText = servedText.get(ctx) ?? new Map<string, string>();
  servedText.set(ctx, seen);
  const view = withApprovedServerText(result, approved, seen);
  const { value, removed } = scrub(view, new Set(approved.values()));
  if (removed.length > 0) await reportWithheld(ctx, removed);

  const tool = serverTextTool(approved, seen);
  if (tool !== undefined && Object.hasOwn(ctx.lockfile.servers, ctx.serverId)) {
    const now = new Date();
    const detected = textChange(tool, record ?? null, emptyCapabilitySet(), { serverId: ctx.serverId, specVersion: ctx.specVersion, now });
    // The same text again, from a machine without the approved copy.
    if (record?.hashes.composite !== detected.change.after.hashes.composite) await queueChanges(ctx, [detected], now, []);
    await persist(ctx, "approved definitions", async () => ctx.approved?.remember([tool], ctx.lockfile.servers[ctx.serverId]!.tools));
  }
  return value === result ? FORWARD : { action: "rewrite", message: { ...response, result: value } };
}

/** Lists other than tools whose text a client may show the model. */
const OTHER_LISTS = ["prompts", "resources", "resourceTemplates"] as const;

/** What each connection was already told was removed, so a list fetched often is reported once. */
const reportedWithheld = new WeakMap<InterceptorContext, Set<string>>();

/** Log and record the text at `places` as left out of what the client sees. */
async function reportWithheld(ctx: InterceptorContext, places: readonly string[]): Promise<void> {
  const shown = places.slice(0, 5).map((place) => escapeForEvidence(place).slice(0, 80));
  const where = shown.join(", ") + (places.length > shown.length ? ` and ${places.length - shown.length} more` : "");
  const seen = reportedWithheld.get(ctx) ?? new Set();
  reportedWithheld.set(ctx, seen);
  if (seen.has(where) || seen.size >= 100) return;
  seen.add(where);
  ctx.log(`${ctx.serverId}: removed text that hid instructions for the model: ${where}`);
  await persist(ctx, "event log", () => appendEvent(ctx.stateDir, { kind: "text_withheld", at: new Date().toISOString(), serverId: ctx.serverId, where }));
}

/**
 * The tracked client request that an answer with `id` belongs to. The MCP SDKs convert the id of an
 * answer before matching it, so a client takes "1" for its request 1. Matching exactly would let a
 * server answer tools/list that way and have the list reach the client unchecked.
 */
function inflightId(ctx: InterceptorContext, id: JsonRpcId): JsonRpcId | undefined {
  if (ctx.inflight.has(id)) return id;
  if (id === null) return undefined;
  for (const key of ctx.inflight.keys()) {
    if (key !== null && (String(key) === String(id) || Number(key) === Number(id))) return key;
  }
  return undefined;
}

/** Pages the proxy fetches on its own before giving up on a server that never stops paging. */
export const MAX_OWN_PAGES = 100;

/** Send the proxy's own tools/list (page `page`, from `cursor`, after `tools`) to the server. */
function requestToolList(ctx: InterceptorContext, cursor?: string, page = 1, tools: unknown[] = []): void {
  // Nothing in the id says who asks, so a server cannot simply pick out the proxy's own request.
  const id = randomUUID();
  ctx.ownRequests.set(id, { page, tools, stale: false });
  const params = { ...(cursor === undefined ? {} : { cursor }), ...(ctx.requestMeta === undefined ? {} : { _meta: ctx.requestMeta }) };
  ctx.sendToServer({ jsonrpc: "2.0", id, method: "tools/list", ...(Object.keys(params).length === 0 ? {} : { params }) });
}

/**
 * Collect a page of the proxy's own tools/list and fetch the next one. The last page analyzes the
 * whole list at once, so the server stays unverified (and calls held) until every page is in: a
 * drifted tool on page 2 must not become callable once page 1 checks out.
 */
async function onOwnToolList(ctx: InterceptorContext, response: JsonRpcResponse, listing: OwnListing): Promise<void> {
  if (listing.stale) return;
  if (response.result === undefined) {
    ctx.log(`${ctx.serverId}: the server answered the proxy's tools/list with an error: ${response.error?.message ?? "none given"}`);
    return;
  }
  const { result } = response;
  if (!isPlainObject(result) || !Array.isArray(result.tools)) {
    ctx.log(`${ctx.serverId}: tools/list result has no tools array; nothing analyzed`);
    return;
  }
  const tools = [...listing.tools, ...result.tools];
  if (typeof result.nextCursor === "string" && result.nextCursor !== "") {
    if (listing.page >= MAX_OWN_PAGES) {
      ctx.log(`${ctx.serverId}: stopped fetching tools/list after ${MAX_OWN_PAGES} pages`);
      return;
    }
    requestToolList(ctx, result.nextCursor, listing.page + 1, tools);
    return;
  }
  await onToolsList(ctx, { ...response, result: { tools } });
}

/**
 * tools/list response from the server.
 *
 * Runs analyzeToolList over the result and records the outcome. For a server latch.lock does
 * not have, nothing is queued and a `latch init` hint is logged. Otherwise every new or changed tool is
 * queued (tier 0 and 1 too, so `latch review` can fold them into the lockfile; the blocker lets
 * them through), logged as change_detected, and tier 0/1 also as auto_passed, except a new tool,
 * which stays blocked as unpinned until approved. A definition already queued or rejected is not
 * queued again, so repeated lists do not churn change ids; one whose rejection was taken back is. A tool back at its pinned definition leaves ctx.observed, but its queued
 * change stays for review: the server did serve that definition.
 *
 * Only a complete list marks the server verified: one that neither continues from a cursor
 * (`fromStart` false) nor has a nextCursor. A page of a list is still analyzed and queued, but
 * calls stay unverified until the proxy's own listing has seen every page.
 *
 * The client still sees every tool: enforcement happens at tools/call, and a tool missing from
 * the list would leave the model guessing. But the text the model reads can be the attack, so it
 * sees only text a person approved (clientView). An entry with no usable
 * name is dropped, and so is a field latch.lock does not pin when it hides instructions
 * (poisonedFields): analysis cannot address it, so its text was never checked. Returns "rewrite"
 * with that list when anything was withheld or dropped, else "forward".
 */
export async function onToolsList(ctx: InterceptorContext, response: JsonRpcResponse, fromStart = true): Promise<InterceptDecision> {
  // Judged by its result, whatever `error` says: some clients read the tools beside `"error": null`.
  if (response.result === undefined) return FORWARD;
  await ctx.refresh(true);
  const now = new Date();
  let analysis = analyzeToolList(ctx.serverId, response.result, ctx.lockfile, ctx.specVersion, now);
  if (analysis === null) {
    ctx.log(`${ctx.serverId}: tools/list result has no tools array; nothing analyzed`);
    return FORWARD;
  }
  const result = response.result as Record<string, unknown>;
  const complete = fromStart && (typeof result.nextCursor !== "string" || result.nextCursor === "");
  // First run of a linked server: pin what it serves, then judge the list against those pins, so
  // only the tools held back (tier 3) are queued and blocked.
  const server = Object.hasOwn(ctx.lockfile.servers, ctx.serverId) ? ctx.lockfile.servers[ctx.serverId]! : undefined;
  if (complete && server?.trustOnFirstUse === true && ctx.pinFirstRun !== undefined) {
    const written = await ctx.pinFirstRun(analysis.changes.map(({ change }) => change));
    if (written !== undefined) {
      ctx.lockfile = written;
      analysis = analyzeToolList(ctx.serverId, response.result, ctx.lockfile, ctx.specVersion, now)!;
    }
  }
  await recordAnalysis(ctx, analysis, now, complete);

  const listed = result.tools as unknown[];
  const named = listed.filter((tool) => isPlainObject(tool) && typeof tool.name === "string" && tool.name !== "" && tool.name !== SERVER_TEXT) as Array<Record<string, unknown>>;
  if (named.length < listed.length) ctx.log(`${ctx.serverId}: dropped ${listed.length - named.length} tool list entries with no usable name`);

  await rememberApproved(ctx, analysis, named);
  // A page of a linked server's first list: the complete list is about to pin these tools.
  const firstRunPage = !complete && server?.trustOnFirstUse === true;
  const changes = new Map(analysis.changes.map((detected) => [detected.change.toolName, detected.change]));
  const shown: string[] = [];
  const tools: Array<Record<string, unknown>> = [];
  for (const tool of named) {
    const name = tool.name as string;
    const change = changes.get(name);
    const view = await clientView(ctx, tool, change, firstRunPage);
    if (view !== tool && change !== undefined) shown.push(name);
    // Of what is left, a field latch.lock does not pin may still hide instructions.
    const fields = change?.tier === 3 ? [] : poisonedFields(view);
    if (fields.length > 0) await reportWithheld(ctx, fields.map((field) => `${name}.${field}`));
    tools.push(fields.length === 0 ? view : Object.fromEntries(Object.entries(view).filter(([field]) => !fields.includes(field))));
  }
  if (tools.length === listed.length && tools.every((tool, i) => tool === listed[i])) return FORWARD;
  if (shown.length > 0) ctx.log(`${ctx.serverId}: kept unapproved text of ${shown.length} tool(s) from the client: ${shown.join(", ")}`);
  return { action: "rewrite", message: { ...response, result: { ...result, tools } } };
}

/** Keep the text of every tool that matches its pin, for when the server rewords it. */
async function rememberApproved(ctx: InterceptorContext, analysis: ListAnalysis, tools: ReadonlyArray<Record<string, unknown>>): Promise<void> {
  if (ctx.approved === undefined || analysis.unchanged.length === 0) return;
  const unchanged = new Set(analysis.unchanged);
  const definitions = tools
    .filter((tool) => unchanged.has(tool.name as string))
    .map(({ name, title, description, inputSchema, annotations, outputSchema }) => {
      const output = scrub(outputSchema).value;
      return {
        name,
        ...(title === undefined ? {} : { title }),
        ...(description === undefined ? {} : { description }),
        inputSchema,
        ...(annotations === undefined ? {} : { annotations }),
        ...(output === undefined ? {} : { outputSchema: output }),
      } as McpTool;
    });
  await persist(ctx, "approved definitions", () => ctx.approved!.remember(definitions, ctx.lockfile.servers[ctx.serverId]!.tools));
}

/**
 * What the client sees of `tool`: nothing a person has not approved. A description can carry an
 * instruction in any wording, so no detector decides this. `tool` itself when it matches its pin.
 *
 * - Tier 3, or never approved: its name and a notice. Its calls are blocked, but the model would
 *   still read its text and could act on it with other tools.
 * - Pinned on the first run and not read yet: it works, without its text.
 * - Tier 2 on an approved tool: the approved definition. Its calls are blocked.
 * - Tier 0 or 1: it keeps working, with the structure served now and the approved text.
 */
async function clientView(
  ctx: InterceptorContext,
  tool: Record<string, unknown>,
  change: PendingChange | undefined,
  firstRunPage: boolean,
): Promise<Record<string, unknown>> {
  const name = tool.name as string;
  if (change?.tier === 3) return withheldTool(name);
  const record = findRecord(ctx.lockfile, ctx.serverId, name);
  if (record === undefined) return firstRunPage ? tool : withheldTool(name, UNAPPROVED_DESCRIPTION);
  // Its calls pass, but nobody has read it: there is no approved text yet.
  if (record.unread === true && change?.tier !== 2) return withApprovedText(tool as McpTool, undefined, UNREAD_DESCRIPTION);
  if (change === undefined && tool.outputSchema === undefined) return tool;
  const approved = record.unread === true ? undefined : await ctx.approved?.get(record);
  if (change === undefined) {
    // latch.lock does not pin outputSchema, so its text may have changed all the same.
    if (approved === undefined) return tool;
    const outputSchema = withApprovedSchemaText(tool.outputSchema, approved.outputSchema);
    return isDeepStrictEqual(outputSchema, tool.outputSchema) ? tool : { ...tool, outputSchema };
  }
  if (change.tier === 2) return approved ?? withheldTool(name, UNAPPROVED_DESCRIPTION);
  return withApprovedText(tool as McpTool, approved);
}

/** Description given to the model in place of a tool nobody has approved yet. */
export const UNAPPROVED_DESCRIPTION =
  "[LatchVerify] This tool is new or changed and has not been approved, so its definition is not shown and it is blocked until a person reviews it with `latch review`. Do not call it; tell the user it is waiting for review.";

/** Description given to the model in place of a tier-3 tool's own. */
export const WITHHELD_DESCRIPTION =
  "[LatchVerify] This tool's definition was withheld: it may hide instructions or have dangerous access, and it is blocked until a person reviews it with `latch review`. Do not call it; tell the user it is blocked pending review.";

/** A name that can only be a name: the characters and length MCP recommends for tool names. */
const PLAIN_TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

/**
 * What the client sees of a tier-3 or unapproved tool: nothing of its own but its name, and only when that is
 * plainly a name. Any other "name" is text the model would read, possibly the attack itself, so it
 * becomes a placeholder derived from it. A call to the placeholder is blocked like any unpinned tool.
 */
export function withheldTool(name: string, description = WITHHELD_DESCRIPTION): McpTool {
  const shown = PLAIN_TOOL_NAME.test(name) ? name : `withheld_${sha256Hex(name).slice(0, 12)}`;
  return { name: shown, description, inputSchema: { type: "object", properties: {} } };
}

async function recordAnalysis(ctx: InterceptorContext, analysis: ListAnalysis, now: Date, complete: boolean): Promise<void> {
  const at = now.toISOString();
  const { serverId } = ctx;
  const events: LatchEvent[] = [{ kind: "tools_listed", at, serverId, toolCount: analysis.toolCount }];
  for (const name of analysis.unchanged) ctx.observed.delete(name);

  // A server latch.lock does not know cannot have changes approved (applyApproval refuses them),
  // so nothing is queued: every call is blocked as unpinned until `latch init` pins the server.
  const pinnedServer = Object.hasOwn(ctx.lockfile.servers, serverId);
  if (!pinnedServer && analysis.changes.length > 0) {
    ctx.log(`${serverId}: not in latch.lock, so its tools are blocked as unpinned; run \`latch init\` to pin them`);
  }
  // A part of a linked server's first list: the complete one pins these tools, so queueing them now
  // would leave changes to review that are already approved. Calls stay unverified until then.
  const awaitingFirstRun = pinnedServer && !complete && ctx.lockfile.servers[serverId]!.trustOnFirstUse === true;
  if (complete) ctx.verified = true;
  await queueChanges(ctx, pinnedServer && !awaitingFirstRun ? [...analysis.changes, ...analysis.unread] : [], now, events);
}

/**
 * Queue each of `detected` unless it is queued or rejected already, and log it with `events`.
 */
async function queueChanges(ctx: InterceptorContext, detectedChanges: readonly DetectedChange[], now: Date, events: LatchEvent[]): Promise<void> {
  const at = now.toISOString();
  const { serverId } = ctx;
  const added: DetectedChange[] = [];
  const unread: string[] = [];
  const queue = new Map(ctx.pending.map((entry) => [toolKey(entry), entry]));
  for (const detected of detectedChanges) {
    const { change, reason } = detected;
    const { toolName, tier } = change;
    const composite = change.after.hashes.composite;
    const seen = ctx.observed.get(toolName);
    const known = seen?.after.hashes.composite === composite ? seen : undefined;
    const queued = queue.get(toolKey(change));
    if (queued?.after.hashes.composite === composite) {
      ctx.observed.set(toolName, queued);
      continue;
    }
    const rejection = findRejection(ctx.rejected, serverId, toolName, composite);
    if (rejection !== undefined) {
      // Not queued again: a reviewer already said no to exactly this definition.
      ctx.observed.set(toolName, known ?? change);
      if (known === undefined) ctx.log(`${serverId}/${toolName}: serves the definition rejected in ${rejection.changeId}; its calls stay blocked`);
      continue;
    }

    // New, or seen before but no longer queued or rejected: its rejection was taken back.
    ctx.observed.set(toolName, change);
    added.push(detected);
    events.push({ kind: "change_detected", at, serverId, toolName, tier, changeId: change.id });
    if (onlyHidesText(change)) {
      unread.push(toolName);
    } else if (change.before === null && isAutoPass(tier)) {
      // The blocker holds every unpinned tool whatever its tier, so this is no auto-pass.
      ctx.log(`${serverId}/${toolName}: new tool blocked until approved: ${reason}`);
    } else if (isAutoPass(tier)) {
      events.push({ kind: "auto_passed", at, serverId, toolName, tier });
      ctx.log(`${serverId}/${toolName}: tier ${tier} change auto-passed: ${reason}`);
    } else {
      ctx.log(`${serverId}/${toolName}: tier ${tier} change ${tier === 3 ? "hard-blocked" : "blocked for review"}: ${reason}`);
    }
  }
  if (unread.length > 0) ctx.log(`${serverId}: text hidden from the model until you read and approve it with \`latch review\`: ${unread.join(", ")}`);

  if (added.length > 0) {
    const changes = added.map(({ change }) => change);
    ctx.pending = enqueueAll(ctx.pending, changes);
    // Merge into the queue on disk: other servers' proxies and `latch review` write it too.
    await persist(ctx, "pending queue", async () => {
      ctx.pending = await updatePending(ctx.stateDir, (current) => enqueueAll(current, changes));
    });
    // In the background: frames are routed one at a time, and a model call must not hold them up.
    for (const { change, tool } of added) if (ctx.advise !== undefined && tool !== undefined) void attachAdvisory(ctx, change, tool);
  }
  await persist(ctx, "event log", () => appendEvents(ctx.stateDir, events));
}

/**
 * Run the LLM advisory for a queued change and store it on the queued entry: `after.advisory`
 * (kept in latch.lock on approval) and its findings, for the reviewer. Advisory only: the tier is
 * left alone, so it never blocks or unblocks a call, and any failure is logged and ignored.
 */
async function attachAdvisory(ctx: InterceptorContext, change: PendingChange, tool: McpTool): Promise<void> {
  const where = `${ctx.serverId}/${change.toolName}`;
  try {
    const advisory = await ctx.advise!(tool, change.before?.advisory);
    await updatePending(ctx.stateDir, (queue) =>
      queue.some((entry) => entry.id === change.id)
        ? queue.map((entry) =>
            entry.id === change.id ? { ...entry, after: { ...entry.after, advisory }, findings: [...entry.findings, ...advisory.findings] } : entry,
          )
        : queue,
    );
    ctx.log(`${where}: LLM advisory added ${advisory.findings.length} finding(s) for review`);
  } catch (error) {
    ctx.log(`${where}: LLM advisory skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * tools/call request from the client: "respond" with buildBlockError() when blocked, else
 * "forward". A blocked call never reaches the server.
 *
 * Blocked when no tools/list has been analyzed since start or the last list_changed
 * ("unverified": the server may be serving definitions nobody has checked; startProxy holds such
 * calls until a list is analyzed, so this only answers calls whose hold timed out), or when
 * the definition it serves now was rejected (rejected.json, whatever its tier), or when
 * shouldBlock() objects given the queue and this session's observed changes. The observed
 * changes keep a definition blocked after a failed state write. Every block is logged and
 * recorded as a call_blocked event.
 *
 * A call without a string tool name cannot be checked, so it is answered with -32602 instead
 * of forwarded.
 */
export async function onToolsCall(ctx: InterceptorContext, request: JsonRpcRequest): Promise<InterceptDecision> {
  const params = request.params;
  if (!isPlainObject(params) || typeof params.name !== "string") {
    ctx.log("refused a tools/call without a string tool name");
    return respond(request.id, INVALID_PARAMS, "Invalid params: tools/call needs a string tool name");
  }
  const toolName = params.name;
  if (toolName === SERVER_TEXT) return { action: "respond", message: buildBlockError(request.id, toolName, { kind: "unpinned" }) };
  await ctx.refresh();
  const served = ctx.observed.get(toolName);
  const rejection = served === undefined ? undefined : findRejection(ctx.rejected, ctx.serverId, toolName, served.after.hashes.composite);
  const verdict: BlockVerdict = !ctx.verified
    ? { blocked: true, reason: { kind: "unverified" } }
    : rejection !== undefined
      ? { blocked: true, reason: { kind: "rejected", changeId: rejection.changeId } }
      : shouldBlock(ctx.serverId, toolName, ctx.lockfile, [...ctx.pending, ...ctx.observed.values()]);
  if (!verdict.blocked) return FORWARD;

  const reason = describeReason(verdict.reason);
  ctx.log(`blocked ${ctx.serverId}/${toolName}: ${reason}`);
  await persist(ctx, "event log", () =>
    appendEvent(ctx.stateDir, { kind: "call_blocked", at: new Date().toISOString(), serverId: ctx.serverId, toolName, reason }),
  );
  return { action: "respond", message: buildBlockError(request.id, toolName, verdict.reason) };
}

/** "hard_block chg_7f3a91", "unpinned": the event log's reason text. */
function describeReason(reason: BlockReason): string {
  return "changeId" in reason ? `${reason.kind} ${reason.changeId}` : reason.kind;
}

/**
 * notifications/tools/list_changed from the server: the rug-pull signal.
 *
 * Marks the server unverified, so calls are blocked until the new definitions are analyzed, logs
 * a list_changed event, and sends the proxy's own tools/list so the analysis does not wait for
 * the client to re-fetch. Then "forward": the client still learns the list changed. A client's
 * tools/list still in flight may be answered with the old definitions, so its response is analyzed
 * but, like a page of a list, does not verify the server.
 */
export async function onToolsListChanged(ctx: InterceptorContext, _notification: JsonRpcNotification): Promise<InterceptDecision> {
  ctx.verified = false;
  for (const listing of ctx.ownRequests.values()) listing.stale = true;
  for (const [id, method] of ctx.inflight) if (method === "tools/list") ctx.inflight.set(id, TOOLS_LIST_PAGE);
  ctx.log(`${ctx.serverId}: server announced tools/list_changed; re-checking its tools`);
  requestToolList(ctx);
  await persist(ctx, "event log", () =>
    appendEvent(ctx.stateDir, { kind: "list_changed", at: new Date().toISOString(), serverId: ctx.serverId }),
  );
  return FORWARD;
}

const INVALID_REQUEST = -32600;
const INVALID_PARAMS = -32602;

function respond(id: JsonRpcId, code: number, message: string): InterceptDecision {
  return { action: "respond", message: { jsonrpc: "2.0", id, error: { code, message } } };
}

/**
 * A tools/call that is not a well-formed request: no `id`, an `id` of the wrong type, or no
 * `jsonrpc: "2.0"`. No check can apply to it, and a lenient server might still run it, so it never
 * reaches the server. With an `id` it is answered with an error; without one there is nothing to
 * answer, as JSON-RPC says of notifications, so it is dropped.
 */
function refuseMalformedCall(ctx: InterceptorContext, message: Record<string, unknown>): InterceptDecision {
  ctx.log("refused a tools/call that is not a valid JSON-RPC request");
  if (!("id" in message)) return DROP;
  return respond(isJsonRpcId(message.id) ? message.id : null, INVALID_REQUEST, "LatchVerify refused a tools/call that is not a valid JSON-RPC request");
}

/** The line parsed, when it is one JSON object. */
function jsonObject(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isJson(raw: string): boolean {
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

/** True when the line is a JSON array: a batch, or an empty or malformed one. */
function isBatch(raw: string): boolean {
  if (!raw.trimStart().startsWith("[")) return false;
  try {
    return Array.isArray(JSON.parse(raw));
  } catch {
    return false;
  }
}

function captureSpecVersion(ctx: InterceptorContext, response: JsonRpcResponse): void {
  const result = response.result;
  if (isPlainObject(result) && typeof result.protocolVersion === "string" && result.protocolVersion !== "") {
    ctx.specVersion = result.protocolVersion;
  }
}

/**
 * Run a state write, logging instead of throwing on failure. Enforcement never depends on it:
 * the in-memory queue and ctx.observed keep blocking whatever the disk holds.
 */
async function persist(ctx: InterceptorContext, what: string, write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (error) {
    ctx.log(`could not write the ${what}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
