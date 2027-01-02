import { href } from "./router.js";
import type { CapabilitySet, ClientReport, ClientServerState, ClientsReport, LatchEvent, LockFile, PendingChange, Tier, Transport } from "@schema/index.js";
import { SERVER_TEXT, onlyHidesText, pinnedTools } from "@schema/index.js";

/** Semantic color of a badge, dot or row. Maps to theme tokens in components/ui.tsx. */
export type Tone = "neutral" | "success" | "warning" | "destructive" | "info";

/** What each tier means and what the proxy does with it (src/analyze/tiers.ts). */
export const TIER_INFO: Record<Tier, { label: string; action: string; tone: Tone }> = {
  0: { label: "Text only", action: "text to read", tone: "neutral" },
  1: { label: "Narrowed", action: "narrowed, text to read", tone: "success" },
  2: { label: "Needs review", action: "blocked until reviewed", tone: "warning" },
  3: { label: "High risk", action: "hard-blocked", tone: "destructive" },
};

/** Plain words for the capability keys the differ reports (src/analyze/differ.ts). */
const CAPABILITY_WORDS: Record<string, string> = {
  "filesystem.read": "read files",
  "filesystem.write": "write files",
  "filesystem.scope": "reach any file path",
  "exec.enabled": "run programs",
  "exec.shell": "run shell commands",
  "exec.commands": "run any command or argument",
  "network.egress": "make network requests",
  "network.unconstrained": "reach any URL",
  "credentials.readsEnv": "read environment variables",
  "inputs.open": "accept parameters it does not name",
  "credentials.readsSecrets": "read secrets",
};

/** "filesystem.read" → "read files"; "network.domains:x.com" → "reach x.com"; unknown keys as is. */
export function capabilityLabel(key: string): string {
  const known = CAPABILITY_WORDS[key];
  if (known !== undefined) return known;
  const [kind, value] = splitOnce(key, ":");
  if (value === undefined) return key;
  if (kind === "network.domains") return `reach ${value}`;
  if (kind === "filesystem.paths") return `access ${value}`;
  if (kind === "exec.commands") return `run ${value}`;
  if (kind === "inputs") return `take any text in "${value}"`;
  if (kind === "crossServerRefs") return `reference tool ${value}`;
  return key;
}

const splitOnce = (text: string, separator: string): [string, string | undefined] => {
  const at = text.indexOf(separator);
  return at === -1 ? [text, undefined] : [text.slice(0, at), text.slice(at + separator.length)];
};

const list = (items: string[]): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** `text` ending in a full stop, so another sentence can follow it; ., ? and ! endings are kept. */
export const sentence = (text: string): string => (/[.?!]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/**
 * `text` with its invisible characters shown as [U+XXXX]: zero-width and bidi tricks in a tool's
 * description would otherwise work on the reviewer too. Line breaks and tabs stay as they are.
 */
export function visibleText(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) => {
    if (char === "\n" || char === "\t") return char;
    return `[U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`;
  });
}

/**
 * A poll key that changes on every tenth poll, for data that is costly to read and rarely changes
 * outside a decision (which reloads everything): GET /api/clients parses every client's config,
 * ~/.claude.json included; GET /api/lockfile/git runs four git commands; settings change only
 * from Settings, which reloads; rejections only through a decision.
 */
export const slowPollKey = (pollKey: number): number => Math.floor(pollKey / 10);

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A server's status while all that waits is text to read. */
const TEXT_TO_READ = "Text to read";

/** A change's tool, or what its entry for the server's own text is called. */
export const changeName = (change: Pick<PendingChange, "toolName">): string => (change.toolName === SERVER_TEXT ? "The server's own instructions" : change.toolName);

/** Waiting for a person to read, with no call blocked: first-run and server text, and rewords. */
export const isToRead = (change: PendingChange): boolean => change.tier <= 1 && (onlyHidesText(change) || change.before !== null);

/** The queue's parts, for its filter. Text a detector objects to counts as blocked: it needs a close look. */
export type QueuePart = "all" | "blocked" | "read";
export const inQueuePart = (change: PendingChange, part: QueuePart): boolean => part === "all" || isToRead(change) === (part === "read");

/** The texts to read, grouped by server in queue order, the server's own instructions first. */
export function textsToRead(changes: readonly PendingChange[]): Array<{ serverId: string; changes: PendingChange[] }> {
  const groups = new Map<string, PendingChange[]>();
  for (const change of changes.filter(isToRead)) groups.set(change.serverId, [...(groups.get(change.serverId) ?? []), change]);
  return [...groups].map(([serverId, list]) => ({ serverId, changes: list.sort((a, b) => Number(b.toolName === SERVER_TEXT) - Number(a.toolName === SERVER_TEXT)) }));
}

/** A tool's queued texts one by one: where each stands in plain words (null for the description), and the text. */
export function textParts(text: string): Array<{ place: string | null; text: string }> {
  return visibleText(text)
    .split(/\n\n(?=\[[^\]\n]+\] )/)
    .flatMap((part) => part.split(/^(?=\[(?:instructions|serverInfo|prompts|resources|resourceTemplates)[^\]\n]*\]\n)/m))
    .filter((part) => part !== "")
    .map((part) => {
      const match = /^\[([^\]\n]+)\][ \n]/.exec(part);
      return match ? { place: match[1]!, text: part.slice(match[0].length) } : { place: null, text: part };
    });
}

/**
 * A one-paragraph explanation of a pending change for the reviewer, and the tone to show it in.
 * The tone follows the tier as well as the capabilities: a blocked change never reads as an
 * all-clear just because its capabilities did not move (hidden instructions keep them as is).
 */
export function explainChange(change: PendingChange): { headline: string; details: string[]; tone: Tone } {
  if (onlyHidesText(change)) {
    const ownText = change.toolName === SERVER_TEXT;
    const suspicious = change.tier === 3;
    return {
      headline: suspicious ? "This text may hide instructions. Read it closely." : ownText ? "Read what this server tells the model." : "Read this tool's text.",
      details: [
        ownText
          ? "A server can send the model instructions of its own, and describe its prompts and resources."
          : "The tool works since its server's first run, but nobody has read its text yet.",
        `The model ${ownText && change.before !== null ? "keeps seeing the text you approved" : "does not see it"} until you approve it. No calls are blocked.`,
      ],
      tone: suspicious ? "destructive" : "warning",
    };
  }
  const gained = [...change.capabilityDelta.gained, ...change.capabilityDelta.loosened].map(capabilityLabel);
  const lost = change.capabilityDelta.lost.map(capabilityLabel);
  const critical = change.findings.filter((finding) => finding.severity === "critical").length;
  const tier = TIER_INFO[change.tier];

  const subject = change.before === null ? "This tool is new and was never approved." : "This tool changed since it was approved.";
  // A new tool is blocked whatever its tier; only a change to an approved one auto-passes.
  const isNew = change.before === null;
  const blocked = change.tier >= 2 || isNew;
  const headline =
    gained.length > 0 ? `It can now ${list(gained)}.`
    : lost.length > 0 && !blocked ? "Its capabilities only narrowed."
    : !blocked ? "Its capabilities did not change."
    : critical > 0 ? `Its capabilities did not change, but its text has ${plural(critical, "critical finding")}.`
    : isNew ? "It has no capability LatchVerify tracks, but a new tool still needs approval."
    : "Its capabilities did not change, but it still needs review.";
  const tone: Tone = gained.length > 0 || change.tier === 3 ? "destructive" : blocked ? "warning" : "success";
  const details = [subject];
  if (lost.length > 0) details.push(`It can no longer ${list(lost)}.`);
  if (change.findings.length > 0) {
    details.push(`${plural(change.findings.length, "finding")}${critical > 0 ? `, ${critical} critical` : ""}.`);
  }
  // Tier 2's action reads "blocked until reviewed", which would say "until" twice in this sentence.
  const verb = change.tier === 2 || (isNew && change.tier < 2) ? "blocked" : tier.action;
  details.push(blocked ? `The proxy ${verb} calls to it until you approve this definition.` : "Calls to it still work.");
  if (!blocked) details.push("The model keeps seeing the text you approved until you approve this one, so read it first.");
  return { headline, details, tone };
}

/** Short capability tags for a tool, for tables. */
export function capabilityChips(caps: CapabilitySet): string[] {
  const chips: string[] = [];
  const fs = caps.filesystem;
  if (fs.read || fs.write) chips.push(`files: ${[fs.read && "read", fs.write && "write"].filter(Boolean).join("/")} (${fs.scope})`);
  if (caps.exec.enabled) chips.push(caps.exec.shell ? "shell" : "exec");
  if (caps.network.egress) chips.push(caps.network.unconstrained ? "network: any URL" : `network: ${caps.network.domains.join(", ") || "egress"}`);
  if (caps.credentials.readsEnv) chips.push("env vars");
  if (caps.credentials.readsSecrets) chips.push("secrets");
  if (caps.crossServerRefs.length > 0) chips.push(`refs: ${caps.crossServerRefs.join(", ")}`);
  return chips;
}

/** True when a tool can reach exec, credentials, unconstrained files or any URL. */
export function isHighReach(caps: CapabilitySet): boolean {
  return (
    caps.exec.enabled ||
    caps.credentials.readsEnv ||
    caps.credentials.readsSecrets ||
    caps.filesystem.scope === "unconstrained" ||
    caps.network.unconstrained ||
    caps.crossServerRefs.length > 0
  );
}

/** One row of the comparison table: a capability group's approved and current value. */
export interface CapabilityRow {
  group: string;
  before: string;
  after: string;
  changed: boolean;
}

function capabilityValues(caps: CapabilitySet): Array<[string, string]> {
  const fs = caps.filesystem;
  const net = caps.network;
  const flags = (pairs: Array<[boolean | undefined, string]>) =>
    pairs
      .filter(([on]) => on)
      .map(([, name]) => name)
      .join(", ") || "none";
  return [
    ["Filesystem", fs.read || fs.write ? `${flags([[fs.read, "read"], [fs.write, "write"]])} (${fs.scope}${fs.paths.length ? `: ${fs.paths.join(", ")}` : ""})` : "no access"],
    ["Network", net.egress ? (net.unconstrained ? "any URL" : net.domains.join(", ") || "egress") : "no access"],
    ["Shell / exec", caps.exec.enabled ? (caps.exec.shell ? "shell commands" : caps.exec.commands ? `only: ${caps.exec.commands.join(", ")}` : "programs (argv)") : "no access"],
    // Records pinned before 0.4.1 do not list their inputs.
    ["Free-text inputs", caps.inputs ? [...caps.inputs.freeText, ...(caps.inputs.open ? ["anything unnamed"] : [])].join(", ") || "none" : "not recorded"],
    ["Credentials", flags([[caps.credentials.readsEnv, "environment"], [caps.credentials.readsSecrets, "secrets"]])],
    ["Cross-server refs", caps.crossServerRefs.join(", ") || "none"],
    [
      "Declared hints",
      flags([
        [caps.declared.readOnlyHint, "readOnly"],
        [caps.declared.destructiveHint, "destructive"],
        [caps.declared.openWorldHint, "openWorld"],
      ]),
    ],
  ];
}

const NOTHING: ReadonlySet<string> = new Set(["not recorded", "no access", "none"]);

/**
 * Approved vs current, one row per capability group. `before` null: the tool was never approved,
 * and a row counts as changed only when the new tool has something in that group.
 */
export function capabilityRows(before: CapabilitySet | null, after: CapabilitySet): CapabilityRow[] {
  const beforeValues = before ? capabilityValues(before) : null;
  return capabilityValues(after).map(([group, value], i) => {
    const previous = beforeValues?.[i]?.[1];
    return {
      group,
      before: previous ?? "not approved",
      after: value,
      changed: previous === undefined ? !NOTHING.has(value) : previous !== "not recorded" && previous !== value,
    };
  });
}

const EVENT_TITLES: Record<LatchEvent["kind"], string> = {
  tools_listed: "Tool list checked",
  list_changed: "Server announced a change",
  change_detected: "Change detected",
  auto_passed: "Change auto-passed",
  call_blocked: "Call blocked",
  approved: "Change approved",
  rejected: "Change rejected",
  unrejected: "Rejection taken back",
  text_withheld: "Hidden instructions removed",
  lock_tampered: "latch.lock changed outside LatchVerify",
  lock_unrecorded: "latch.lock has no integrity record",
};

export const EVENT_KINDS = Object.keys(EVENT_TITLES) as Array<LatchEvent["kind"]>;

export const eventTitle = (kind: LatchEvent["kind"]): string => EVENT_TITLES[kind];

/** The event in words: who, what, and how it should be colored. */
export function describeEvent(event: LatchEvent): { title: string; subject: string; detail: string; tone: Tone } {
  const title = EVENT_TITLES[event.kind];
  switch (event.kind) {
    case "tools_listed":
      return { title, subject: event.serverId, detail: `${plural(event.toolCount, "tool")} listed and analyzed`, tone: "info" };
    case "list_changed":
      return { title, subject: event.serverId, detail: "The proxy re-fetched the tool list", tone: "info" };
    case "change_detected":
      return {
        title,
        subject: `${event.serverId} / ${changeName(event)}`,
        detail: `Tier ${event.tier}: ${TIER_INFO[event.tier].action}`,
        tone: TIER_INFO[event.tier].tone,
      };
    case "auto_passed":
      return { title, subject: `${event.serverId} / ${changeName(event)}`, detail: `Tier ${event.tier}: ${TIER_INFO[event.tier].label.toLowerCase()}`, tone: "success" };
    case "call_blocked":
      return { title, subject: `${event.serverId} / ${changeName(event)}`, detail: event.reason, tone: "destructive" };
    case "approved":
      return { title, subject: `${event.serverId} / ${changeName(event)}`, detail: `Approved by ${event.approvedBy}`, tone: "success" };
    case "rejected":
      return { title, subject: `${event.serverId} / ${changeName(event)}`, detail: "Rejected; the tool stays blocked", tone: "neutral" };
    case "unrejected":
      return { title, subject: `${event.serverId} / ${changeName(event)}`, detail: `By ${event.by}; queued for review again when the server next lists it`, tone: "warning" };
    case "text_withheld":
      return { title, subject: event.serverId, detail: `Left out of what the client sees: ${event.where}`, tone: "warning" };
    case "lock_tampered":
      return {
        title,
        subject: event.serverId,
        detail: `${event.path}: the proxy kept the last version LatchVerify wrote. Run \`latch lock accept\` if the edit was yours, or \`latch lock restore\`.`,
        tone: "destructive",
      };
    case "lock_unrecorded":
      return {
        title,
        subject: event.serverId,
        detail: `${event.path}: normal for a new or freshly cloned lockfile, otherwise its record was removed. Check it with \`latch lock status\`, then run \`latch lock accept\`.`,
        tone: "warning",
      };
  }
}

/** The heading over a day's events, in the viewer's time zone: "Today", "Yesterday", or the date. */
export function dayLabel(iso: string, now: number = Date.now()): string {
  const day = new Date(iso);
  if (Number.isNaN(day.getTime())) return "Unknown date";
  const today = new Date(now);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (day.toDateString() === today.toDateString()) return "Today";
  if (day.toDateString() === yesterday.toDateString()) return "Yesterday";
  return day.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

/** "just now", "5 min ago", "3 h ago", "2 days ago"; older than 30 days: the date. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  const seconds = Math.round((now - then) / 1000);
  if (seconds < 0) return new Date(then).toISOString().slice(0, 10);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days <= 30) return `${plural(days, "day")} ago`;
  return new Date(then).toISOString().slice(0, 10);
}

/** Local date and time for tooltips and tables. */
export const dateTime = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
};

/** What the UI knows about one server, from latch.lock, the queue and the event log. */
export interface ServerSummary {
  id: string;
  /** False for a server that appears in the queue or log but not in latch.lock. */
  pinned: boolean;
  transport: Transport | null;
  /** The program the server runs, as latch.lock names it ("npx"); latch.lock never keeps its arguments. */
  program: string | null;
  approvedTools: number;
  pending: number;
  highestPendingTier: Tier | null;
  /** First pending change for this server in review order, for "Review" links. */
  firstPendingId: string | null;
  /** The last tools/list the proxy analyzed for this server, if the log has one. */
  lastListed: { at: string; toolCount: number } | null;
  blockedCalls: number;
  status: { label: string; tone: Tone };
}

/**
 * Per-server summaries, latch.lock servers first (sorted by id), then servers that only appear
 * in the queue or the event log. `pending` is expected in review order.
 */
export function serverSummaries(lock: LockFile | null, pending: PendingChange[], events: LatchEvent[]): ServerSummary[] {
  // One pass over the log, which can hold thousands of events and is summarized on every change.
  const activity = new Map<string, Pick<ServerSummary, "lastListed" | "blockedCalls">>();
  for (const event of events) {
    let seen = activity.get(event.serverId);
    if (seen === undefined) activity.set(event.serverId, (seen = { lastListed: null, blockedCalls: 0 }));
    if (event.kind === "tools_listed") seen.lastListed = { at: event.at, toolCount: event.toolCount };
    if (event.kind === "call_blocked") seen.blockedCalls += 1;
  }
  const pinned = Object.keys(lock?.servers ?? {}).sort();
  const others = new Set([...pending.map((change) => change.serverId), ...activity.keys()]);
  const ids = new Set([...pinned, ...[...others].sort()]);
  return [...ids].map((id) => {
    const entry = lock?.servers[id];
    const queued = pending.filter((change) => change.serverId === id);
    const highest = queued.reduce<Tier | null>((max, change) => (max === null || change.tier > max ? change.tier : max), null);
    const { lastListed, blockedCalls } = activity.get(id) ?? { lastListed: null, blockedCalls: 0 };
    const status: ServerSummary["status"] =
      highest === 3
        ? { label: "High-risk change", tone: "destructive" }
        : highest !== null
          ? { label: queued.every(isToRead) ? TEXT_TO_READ : "Review needed", tone: "warning" }
          : entry?.trustOnFirstUse === true
            ? { label: "Linked, waiting for first run", tone: "neutral" }
            : entry
              ? { label: "Matches latch.lock", tone: "success" }
              : { label: "Not pinned", tone: "neutral" };
    return {
      id,
      pinned: entry !== undefined,
      transport: entry?.transport ?? null,
      program: entry?.program ?? null,
      approvedTools: entry ? pinnedTools(entry).length : 0,
      pending: queued.length,
      highestPendingTier: highest,
      firstPendingId: queued[0]?.id ?? null,
      lastListed,
      blockedCalls,
      status,
    };
  });
}

/** Number of tools in latch.lock whose text a person has approved; tools of a first run wait to be read. */
export const approvedToolCount = (lock: LockFile): number => Object.values(lock.servers).reduce((n, server) => n + pinnedTools(server).filter((tool) => !tool.unread).length, 0);

/** The most recent approvedAt in latch.lock, or null for an empty lockfile. */
export function lastApproval(lock: LockFile): { at: string; by: string; tool: string } | null {
  let latest: { at: string; by: string; tool: string } | null = null;
  for (const server of Object.values(lock.servers)) {
    for (const tool of server.tools) {
      if (tool.unread) continue;
      if (latest === null || Date.parse(tool.approvedAt) > Date.parse(latest.at)) {
        latest = { at: tool.approvedAt, by: tool.approvedBy, tool: `${tool.serverId} / ${tool.name}` };
      }
    }
  }
  return latest;
}

/** How a client's state reads on the dashboard. */
export function clientAnswer(answer: ClientReport["answer"]): { label: string; tone: Tone } {
  switch (answer) {
    case "connected":
      return { label: "Connected", tone: "success" };
    case "declined":
      return { label: "Not connected", tone: "neutral" };
    case "unasked":
      return { label: "Not connected yet", tone: "warning" };
  }
}

/**
 * What one server of a client is, for its row: protected (with what latch.lock and the queue say),
 * waiting for its first run, or not protected and why. `summary` is the server's serverSummaries
 * entry, when latch.lock or the logs know it.
 */
export function clientServerStatus(server: ClientServerState, answer: ClientReport["answer"], summary: ServerSummary | undefined): { label: string; tone: Tone; detail: string } {
  if (!server.linked) {
    if (answer === "connected" && server.id.startsWith("-")) return { label: "Not linked", tone: "warning", detail: "Its name starts with \"-\", which latch would read as an option. Rename it in the client's config." };
    return answer === "connected"
      ? { label: "Not linked", tone: "warning", detail: "Waiting for the next sync. If it stays like this, its name is already used with a different command: rename it in the client's config." }
      : { label: "Not protected", tone: "neutral", detail: "The client starts it directly. Connect the client to put it behind latch." };
  }
  if (server.pin === "absent") return { label: "Not in latch.lock", tone: "warning", detail: "Linked, but latch.lock does not list it: every call is blocked until it is pinned." };
  if (server.pin === "first_run") return { label: "Pinned on first run", tone: "neutral", detail: "Its tools are pinned the first time the client starts it. The model sees their descriptions once you approve them." };
  if (summary !== undefined && summary.pending > 0) return { ...summary.status, detail: summary.status.label === TEXT_TO_READ ? `${plural(summary.pending, "text")} for you to read. Calls work.` : `${summary.pending} ${summary.pending === 1 ? "change waits" : "changes wait"} for review.` };
  return { label: "Protected", tone: "success", detail: `${server.tools} ${server.tools === 1 ? "tool" : "tools"} pinned in latch.lock.` };
}

/** Why the servers in `notWrapped` cannot run behind latch, for the note under their names. */
export function notWrappedReason(notWrapped: ClientReport["notWrapped"]): string {
  const remote = "Remote servers have no command to put behind the proxy.";
  const unsupported = "The others have no command and text arguments LatchVerify can read.";
  const some = (reason: "remote" | "unsupported") => notWrapped.some((server) => server.reason === reason);
  if (!some("remote")) return "Their entries have no command and text arguments LatchVerify can read.";
  return some("unsupported") ? `${remote} ${unsupported}` : remote;
}

/** The browser tab's title, led by how many changes wait for review. */
export const pageTitle = (page: string, waiting: number): string => `${waiting > 0 ? `(${waiting}) ` : ""}${page} · LatchVerify`;

/** True when every word of `text` is in a change's tool, server or findings, or is its tier ("tier 3"). */
export function changeMatches(change: PendingChange, text: string): boolean {
  const words = `${change.toolName}\n${change.serverId}\n${change.before === null ? "new tool" : "changed"}\ntier ${change.tier}\n${change.findings.map((finding) => finding.message).join("\n")}`.toLowerCase();
  return text.toLowerCase().split(/\s+/).every((word) => words.includes(word));
}

/** How much of this machine runs behind latch: servers counted per client, and the clients that leave some unchecked. */
export function protection(report: ClientsReport): { total: number; protected: number; open: Array<{ name: string; count: number; answer: ClientReport["answer"] }> } {
  const clients = report.clients.map((client) => {
    const total = client.servers.length + client.notWrapped.length;
    const count = total - client.servers.filter((server) => server.linked).length;
    return { name: client.name, answer: client.answer, total, count };
  });
  const sum = (key: "total" | "count") => clients.reduce((all, client) => all + client[key], 0);
  return { total: sum("total"), protected: sum("total") - sum("count"), open: clients.filter((client) => client.count > 0).map(({ name, count, answer }) => ({ name, count, answer })) };
}

/** What protection() leaves open, clients the user has not connected apart from servers a connected client keeps unchecked. */
export function uncheckedNotes(open: ReturnType<typeof protection>["open"]): string[] {
  const names = (clients: typeof open) => clients.map((client) => `${client.name} (${client.count})`).join(", ");
  const [connected, others] = [open.filter((client) => client.answer === "connected"), open.filter((client) => client.answer !== "connected")];
  return [...(others.length > 0 ? [`Not connected: ${names(others)}`] : []), ...(connected.length > 0 ? [`Connected, with servers left unchecked: ${names(connected)}`] : [])];
}

/**
 * The one thing to know first, and where to act on it: blocked high-risk changes, then other waiting
 * changes, then servers running unchecked. "All clear" only once every source has loaded; null means
 * not loaded.
 */
export function overallStatus({ queue, coverage, failed }: { queue: readonly PendingChange[] | null; coverage: ReturnType<typeof protection> | null; failed: boolean }): {
  tone: Tone;
  title: string;
  detail: string;
  action: { label: string; href: string } | null;
} {
  const highRisk = queue?.filter((change) => change.tier === 3) ?? [];
  if (highRisk.length > 0) {
    const names = highRisk.slice(0, 3).map((change) => `${change.serverId}/${change.toolName}`);
    return {
      tone: "destructive",
      title: `${plural(highRisk.length, "high-risk change")} blocked`,
      detail: `${names.join(", ")}${highRisk.length > 3 ? ` and ${highRisk.length - 3} more` : ""}: calls are refused until you decide.`,
      action: { label: "Review now", href: href({ page: "review", id: highRisk[0]!.id }) },
    };
  }
  const toRead = queue?.filter(isToRead) ?? [];
  if (queue && toRead.length > 0 && toRead.length === queue.length) {
    const servers = textsToRead(toRead).map((group) => group.serverId);
    return {
      tone: "warning",
      title: `${plural(toRead.length, "text")} to read`,
      detail: `Everything works. Your AI sees what ${servers.slice(0, 3).join(", ")}${servers.length > 3 ? ` and ${servers.length - 3} more` : ""} ${servers.length === 1 ? "says" : "say"} once you approve it.`,
      action: { label: "Read and approve", href: href({ page: "review", id: null }) },
    };
  }
  if (queue && queue.length > 0) {
    return { tone: "warning", title: `${plural(queue.length, "change")} to review`, detail: "Nothing high-risk. Look them over when you have a moment.", action: { label: "Open the queue", href: href({ page: "review", id: null }) } };
  }
  if (failed) return { tone: "warning", title: "Status incomplete", detail: "Some of LatchVerify's data could not be loaded, so this page cannot say that all is well.", action: null };
  if (!queue || !coverage) return { tone: "neutral", title: "Checking...", detail: "Reading the review queue and this machine's MCP clients.", action: null };
  const open = coverage.total - coverage.protected;
  if (open > 0) return { tone: "warning", title: `${plural(open, "server")} unchecked`, detail: "No changes wait for review, but these servers do not run behind LatchVerify.", action: { label: "See which", href: href({ page: "servers" }) } };
  if (coverage.total === 0) return { tone: "neutral", title: "No MCP servers found", detail: "LatchVerify watches for them and shows them here once a client has one.", action: null };
  return { tone: "success", title: "All clear", detail: "Every server runs behind LatchVerify and no change waits for review.", action: null };
}

/** Events as JSON Lines, the format of .latch/events.jsonl itself. */
export const eventLines = (events: readonly LatchEvent[]): string => events.map((event) => `${JSON.stringify(event)}\n`).join("");

/** Servers latch.lock (or the logs) know that no client on this machine starts, for their own section. */
export function unclaimedServers(summaries: readonly ServerSummary[], report: ClientsReport | null): ServerSummary[] {
  const claimed = new Set(report?.clients.flatMap((client) => client.servers.map((server) => server.id)) ?? []);
  return summaries.filter((summary) => !claimed.has(summary.id));
}

/** The Audit page's filters, as kept in its route query. Empty means "any". */
export interface EventFilter {
  kind?: string;
  server?: string;
  /** Text to find in an event's title, server, tool or detail, ignoring case. */
  q?: string;
}

/** The events that pass `filter`, in log order. */
export function filterEvents(log: readonly LatchEvent[], filter: EventFilter): LatchEvent[] {
  const needle = filter.q?.trim().toLowerCase() ?? "";
  return log.filter((event) => {
    if (filter.kind && event.kind !== filter.kind) return false;
    if (filter.server && event.serverId !== filter.server) return false;
    if (needle === "") return true;
    const text = describeEvent(event);
    return `${text.title}\n${text.subject}\n${text.detail}`.toLowerCase().includes(needle);
  });
}

/** True when `needle` (lowercase) is empty or found in a pinned tool's name, server or capabilities. */
export function toolMatches(tool: { name: string; serverId: string; capabilities: CapabilitySet }, needle: string): boolean {
  if (needle === "") return true;
  return [tool.name, tool.serverId, ...capabilityChips(tool.capabilities)].some((text) => text.toLowerCase().includes(needle));
}
