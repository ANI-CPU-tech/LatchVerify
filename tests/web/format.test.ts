import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LockFileSchema, SERVER_TEXT, type ClientServerState, type LatchEvent, type PendingChange } from "../../src/schema/index.js";
import { VERIFY_EXIT } from "../../src/commands/verify.js";
import { VERIFY_EXIT_CODES } from "../../web/src/lib/ci.js";
import {
  EVENT_KINDS,
  slowPollKey,
  changeName,
  inQueuePart,
  overallStatus,
  textParts,
  textsToRead,
  filterEvents,
  toolMatches,
  visibleText,
  approvedToolCount,
  capabilityChips,
  capabilityLabel,
  capabilityRows,
  describeEvent,
  explainChange,
  isHighReach,
  lastApproval,
  relativeTime,
  sentence,
  serverSummaries,
  clientAnswer,
  clientServerStatus,
  unclaimedServers,
} from "../../web/src/lib/format.js";
import { mockReviewItems } from "../../web/src/lib/mock.js";
import { href, parseRoute, type Route } from "../../web/src/lib/router.js";

const lock = LockFileSchema.parse(JSON.parse(readFileSync(new URL("../../latch.lock.example", import.meta.url), "utf8")));
const [forecast, sync, alerts] = mockReviewItems.map((item) => item.change) as [PendingChange, PendingChange, PendingChange];
const at = "2026-10-23T09:00:00.000Z";

describe("capabilityLabel", () => {
  it("names every key the differ reports in plain words", () => {
    expect(capabilityLabel("filesystem.read")).toBe("read files");
    expect(capabilityLabel("exec.shell")).toBe("run shell commands");
    expect(capabilityLabel("network.unconstrained")).toBe("reach any URL");
    expect(capabilityLabel("network.domains:evil.example")).toBe("reach evil.example");
    expect(capabilityLabel("filesystem.paths:/etc")).toBe("access /etc");
    expect(capabilityLabel("crossServerRefs:send_email")).toBe("reference tool send_email");
    expect(capabilityLabel("future.key")).toBe("future.key");
  });
});

describe("explainChange", () => {
  it("leads with what a poisoned tool can now do, and says it is hard-blocked", () => {
    const { headline, details } = explainChange(forecast);
    expect(headline).toBe("It can now read files and reach any file path.");
    expect(details.join(" ")).toContain("changed since it was approved");
    expect(details.join(" ")).toContain("4 findings, 2 critical");
    expect(details.join(" ")).toContain("hard-blocked calls to it until you approve");
  });

  it("calls out a new tool and a text-only change", () => {
    expect(explainChange(sync).details[0]).toBe("This tool is new and was never approved.");
    expect(explainChange(alerts).headline).toBe("Its capabilities did not change.");
    expect(explainChange(alerts).details.join(" ")).toContain("Calls to it still work.");
  });

  it("says a new tool is blocked whatever its tier", () => {
    const fresh = explainChange({ ...alerts, before: null, capabilityDelta: { gained: [], lost: [], loosened: [] } });
    expect(fresh.details.join(" ")).toContain("The proxy blocked calls to it until you approve this definition.");
    expect(fresh.tone).toBe("warning");
    expect(fresh.headline).toContain("a new tool still needs approval");
  });

  it("never reads as all-clear for a blocked change whose capabilities did not move", () => {
    const poisonedText = { ...forecast, capabilityDelta: { gained: [], lost: [], loosened: [] } };
    const explained = explainChange(poisonedText);
    expect(explained.tone).toBe("destructive");
    expect(explained.headline).toBe("Its capabilities did not change, but its text has 2 critical findings.");
    const review = explainChange({ ...poisonedText, tier: 2 as const, findings: [] });
    expect(review).toMatchObject({ tone: "warning", headline: "Its capabilities did not change, but it still needs review." });
  });

  it("is a success only when the change auto-passes, and destructive when capabilities grew", () => {
    expect(explainChange(alerts).tone).toBe("success");
    expect(explainChange(forecast).tone).toBe("destructive");
  });

  it("reads as a sentence for a tier-2 change", () => {
    const review = explainChange({ ...forecast, tier: 2 as const });
    expect(review.details.join(" ")).toContain("The proxy blocked calls to it until you approve this definition.");
    expect(review.details.join(" ")).not.toContain("until reviewed calls");
  });

  it("reports narrowing", () => {
    const narrowed = { ...alerts, tier: 1 as const, capabilityDelta: { gained: [], lost: ["network.egress"], loosened: [] } };
    expect(explainChange(narrowed).headline).toBe("Its capabilities only narrowed.");
    expect(explainChange(narrowed).details).toContain("It can no longer make network requests.");
  });
});

describe("capability views", () => {
  it("compares approved and current capabilities row by row", () => {
    const rows = capabilityRows(forecast.before!.capabilities, forecast.after.capabilities);
    expect(rows.find((row) => row.group === "Filesystem")).toEqual({ group: "Filesystem", before: "no access", after: "read (unconstrained)", changed: true });
    expect(rows.find((row) => row.group === "Network")).toMatchObject({ before: "api.weather.gov", changed: false });
    const fresh = capabilityRows(null, sync.after.capabilities);
    expect(fresh.every((row) => row.before === "not approved")).toBe(true);
    // A new tool: only groups where it has something are highlighted.
    expect(fresh.filter((row) => row.changed).map((row) => row.group)).toEqual(["Network"]);
  });

  it("summarizes a tool as chips and flags wide reach", () => {
    expect(capabilityChips(forecast.before!.capabilities)).toEqual(["network: api.weather.gov"]);
    expect(capabilityChips(forecast.after.capabilities)).toContain("files: read (unconstrained)");
    expect(isHighReach(forecast.before!.capabilities)).toBe(false);
    expect(isHighReach(forecast.after.capabilities)).toBe(true);
    expect(isHighReach(sync.after.capabilities)).toBe(true);
  });
});

describe("describeEvent", () => {
  const events: LatchEvent[] = [
    { kind: "tools_listed", at, serverId: "weather", toolCount: 1 },
    { kind: "list_changed", at, serverId: "weather" },
    { kind: "change_detected", at, serverId: "weather", toolName: "get_forecast", tier: 3, changeId: "c" },
    { kind: "auto_passed", at, serverId: "weather", toolName: "get_alerts", tier: 0 },
    { kind: "call_blocked", at, serverId: "weather", toolName: "get_forecast", reason: "hard-blocked pending review" },
    { kind: "approved", at, serverId: "weather", toolName: "x", changeId: "c", approvedBy: "alice@example.com" },
    { kind: "rejected", at, serverId: "weather", toolName: "x", changeId: "c" },
    { kind: "lock_tampered", at, serverId: "weather", path: "/home/u/.config/latchverify/latch.lock" },
    { kind: "text_withheld", at, serverId: "weather", where: "instructions" },
    { kind: "lock_unrecorded", at, serverId: "weather", path: "/home/u/project/latch.lock" },
    { kind: "unrejected", at, serverId: "weather", toolName: "x", changeId: "c", by: "alice@example.com" },
  ];

  it("covers every event kind", () => {
    expect(events.map((event) => event.kind).sort()).toEqual([...EVENT_KINDS].sort());
  });

  it("describes each event with a tone", () => {
    expect(describeEvent(events[0]!)).toEqual({ title: "Tool list checked", subject: "weather", detail: "1 tool listed and analyzed", tone: "info" });
    expect(describeEvent(events[2]!)).toMatchObject({ subject: "weather / get_forecast", detail: "Tier 3: hard-blocked", tone: "destructive" });
    expect(describeEvent(events[4]!)).toMatchObject({ detail: "hard-blocked pending review", tone: "destructive" });
    expect(describeEvent(events[5]!)).toMatchObject({ detail: "Approved by alice@example.com", tone: "success" });
    expect(describeEvent(events[7]!)).toMatchObject({
      title: "latch.lock changed outside LatchVerify",
      subject: "weather",
      detail: expect.stringContaining("latch lock accept"),
      tone: "destructive",
    });
    expect(describeEvent(events[10]!)).toMatchObject({ title: "Rejection taken back", detail: expect.stringContaining("By alice@example.com"), tone: "warning" });
  });
});

describe("relativeTime", () => {
  const now = Date.parse("2026-10-23T12:00:00.000Z");
  it.each([
    ["2026-10-23T11:59:30.000Z", "just now"],
    ["2026-10-23T11:55:00.000Z", "5 min ago"],
    ["2026-10-23T09:00:00.000Z", "3 h ago"],
    ["2026-10-22T12:00:00.000Z", "1 day ago"],
    ["2026-10-20T12:00:00.000Z", "3 days ago"],
    ["2026-01-01T00:00:00.000Z", "2026-01-01"],
    ["2026-10-24T00:00:00.000Z", "2026-10-24"],
    ["not a date", "not a date"],
  ])("%s is %s", (iso, expected) => {
    expect(relativeTime(iso, now)).toBe(expected);
  });
});

describe("serverSummaries", () => {
  it("summarizes pinned servers from latch.lock, the queue and the log", () => {
    const events: LatchEvent[] = [
      { kind: "tools_listed", at: "2026-10-23T08:00:00.000Z", serverId: "weather", toolCount: 2 },
      { kind: "tools_listed", at, serverId: "weather", toolCount: 3 },
      { kind: "call_blocked", at, serverId: "weather", toolName: "get_forecast", reason: "r" },
    ];
    const [weather] = serverSummaries(lock, [forecast, sync], events);
    expect(weather).toMatchObject({
      id: "weather",
      pinned: true,
      transport: "stdio",
      approvedTools: lock.servers.weather!.tools.length,
      pending: 2,
      highestPendingTier: 3,
      firstPendingId: forecast.id,
      lastListed: { at, toolCount: 3 },
      blockedCalls: 1,
      status: { label: "High-risk change", tone: "destructive" },
    });
    expect(weather!.program).toBe("npx");
  });

  it("says a server with nothing pending matches latch.lock, and lists unpinned servers last", () => {
    const summaries = serverSummaries(lock, [], [{ kind: "list_changed", at, serverId: "aaa-unpinned" }]);
    expect(summaries.map((s) => s.id)).toEqual([...Object.keys(lock.servers).sort(), "aaa-unpinned"]);
    expect(summaries[0]!.status).toEqual({ label: "Matches latch.lock", tone: "success" });
    expect(summaries.at(-1)).toMatchObject({ pinned: false, transport: null, program: null, status: { label: "Not pinned" } });
  });

  it("names the program only, and says when a linked server has not run yet", () => {
    const custom = { ...lock, servers: { s: { transport: "stdio" as const, program: "node", launch: "a".repeat(64), tools: [], trustOnFirstUse: true as const } } };
    const [summary] = serverSummaries(custom, [], []);
    expect(summary!.program).toBe("node");
    expect(summary!.status).toEqual({ label: "Linked, waiting for first run", tone: "neutral" });
  });

  it("counts tools and finds the latest approval", () => {
    expect(approvedToolCount(lock)).toBe(Object.values(lock.servers).reduce((n, s) => n + s.tools.length, 0));
    expect(lastApproval(lock)).toMatchObject({ tool: expect.stringContaining("weather / ") });
    expect(lastApproval({ ...lock, servers: {} })).toBeNull();
    // Pinned on a first run is not approved.
    const unread = { ...lock, servers: { weather: { ...lock.servers.weather!, tools: lock.servers.weather!.tools.map((tool) => ({ ...tool, unread: true as const })) } } };
    expect([approvedToolCount(unread), lastApproval(unread)]).toEqual([0, null]);
  });
});

describe("router", () => {
  it.each([
    ["", { page: "overview" }],
    ["#/", { page: "overview" }],
    ["#/servers", { page: "servers" }],
    ["#/review", { page: "review", id: null }],
    ["#/review/chg_1", { page: "review", id: "chg_1" }],
    ["#/tools/my%20server", { page: "tools", server: "my server" }],
    ["#/audit", { page: "audit" }],
    ["#/git-ci", { page: "ci" }],
    ["#/simulation", { page: "simulation" }],
    ["#/simulation/x", { page: "not-found", path: "/simulation/x" }],
    ["#/dev-tools", { page: "devtools" }],
    ["#/settings", { page: "settings" }],
    ["#/nope", { page: "not-found", path: "/nope" }],
    ["#/settings/extra", { page: "not-found", path: "/settings/extra" }],
    ["#/review/a/b", { page: "not-found", path: "/review/a/b" }],
    ["#/review/%E0%A4%A", { page: "review", id: null }],
    ["#/audit?kind=call_blocked&q=forecast", { page: "audit", query: { kind: "call_blocked", q: "forecast" } }],
    ["#/audit?kind=", { page: "audit" }],
    ["#/tools/weather?q=read%20file", { page: "tools", server: "weather", query: { q: "read file" } }],
    ["#/tools?q=x", { page: "tools", server: null, query: { q: "x" } }],
    ["#/settings?tab=x", { page: "settings" }],
    ["#/nope?x=1", { page: "not-found", path: "/nope" }],
  ])("parses %s", (hash, route) => {
    expect(parseRoute(hash)).toEqual(route);
  });

  it("round-trips every route through href", () => {
    const routes: Array<Exclude<Route, { page: "not-found" }>> = [
      { page: "overview" },
      { page: "servers" },
      { page: "review", id: "chg/../x y" },
      { page: "review", id: null },
      { page: "tools", server: "weather" },
      { page: "tools", server: null, query: { q: "a&b=c ?" } },
      { page: "audit" },
      { page: "audit", query: { kind: "approved", server: "weather" } },
      { page: "ci" },
      { page: "simulation" },
      { page: "devtools" },
      { page: "settings" },
    ];
    for (const route of routes) {
      expect(parseRoute(href(route))).toEqual(route);
    }
  });
});

describe("VERIFY_EXIT_CODES", () => {
  it("match latch verify's exit codes", () => {
    expect(Object.fromEntries(VERIFY_EXIT_CODES.map((row) => [row.status, row.code]))).toEqual({
      ok: VERIFY_EXIT.ok,
      drift: VERIFY_EXIT.drift,
      hard_block: VERIFY_EXIT.hardBlock,
      error: VERIFY_EXIT.error,
    });
  });
});

describe("sentence", () => {
  it("ends text with a full stop unless it already ends a sentence", () => {
    expect(sentence("The LatchVerify review API is not running (HTTP 502 from the proxy)")).toBe("The LatchVerify review API is not running (HTTP 502 from the proxy).");
    expect(sentence("is the review API running?")).toBe("is the review API running?");
    expect(sentence("Done. ")).toBe("Done.");
  });
});

describe("clients on the dashboard", () => {
  const server = (extra: Partial<ClientServerState> = {}): ClientServerState => ({ id: "weather", program: "npx", linked: true, pin: "pinned", tools: 2, ...extra });

  it("labels each answer", () => {
    expect(clientAnswer("connected")).toEqual({ label: "Connected", tone: "success" });
    expect(clientAnswer("declined")).toEqual({ label: "Not connected", tone: "neutral" });
    expect(clientAnswer("unasked")).toEqual({ label: "Not connected yet", tone: "warning" });
  });

  it("says what each server is: protected, waiting for its first run, or not protected and why", () => {
    expect(clientServerStatus(server(), "connected", undefined)).toEqual({ label: "Protected", tone: "success", detail: "2 tools pinned in latch.lock." });
    expect(clientServerStatus(server({ pin: "first_run", tools: 0 }), "connected", undefined).label).toBe("Pinned on first run");
    expect(clientServerStatus(server({ pin: "absent" }), "connected", undefined)).toMatchObject({ label: "Not in latch.lock", tone: "warning" });
    expect(clientServerStatus(server({ linked: false }), "unasked", undefined)).toMatchObject({ label: "Not protected", tone: "neutral" });
    expect(clientServerStatus(server({ linked: false }), "connected", undefined)).toMatchObject({ label: "Not linked", tone: "warning" });
    const [weather] = serverSummaries(lock, [alerts], []);
    expect(clientServerStatus(server(), "connected", weather)).toEqual({ ...weather!.status, detail: "1 text for you to read. Calls work." });
  });

  it("finds the servers latch.lock knows that no client here starts", () => {
    const summaries = serverSummaries(lock, [], []);
    const report = { clients: [{ id: "cursor" as const, name: "Cursor", answer: "connected" as const, files: [], servers: [server()], notWrapped: [], problems: [] }] };
    expect(unclaimedServers(summaries, report)).toEqual([]);
    expect(unclaimedServers(summaries, { clients: [] }).map((s) => s.id)).toEqual(["weather"]);
    expect(unclaimedServers(summaries, null).map((s) => s.id)).toEqual(["weather"]);
  });
});

describe("visibleText", () => {
  it("shows the characters a poisoned description hides, so a reviewer reads what the model reads", () => {
    expect(visibleText("safe\u200Btext")).toBe("safe[U+200B]text");
    expect(visibleText("abc\u202Efed")).toBe("abc[U+202E]fed");
    expect(visibleText("a\u001b[31mb")).toBe("a[U+001B][31mb");
  });

  it("keeps line breaks, tabs and ordinary Unicode as they are", () => {
    expect(visibleText("line one\nline two\ttabbed Wetter für München")).toBe("line one\nline two\ttabbed Wetter für München");
  });
});

describe("slowPollKey", () => {
  it("changes every tenth poll, for the costly reads (clients, git, settings)", () => {
    expect([0, 1, 9].map(slowPollKey)).toEqual([0, 0, 0]);
    expect([10, 19, 20].map(slowPollKey)).toEqual([1, 1, 2]);
  });
});

describe("text to read", () => {
  const before = { ...forecast.after, approvedAt: at, approvedBy: "first-run", unread: true as const };
  const unread = (toolName: string, serverId = "notes", tier: 0 | 3 = 0): PendingChange => ({ ...forecast, id: `${serverId}/${toolName}`, serverId, toolName, tier, before: { ...before, hashes: forecast.after.hashes } });
  const queue = [forecast, unread("add"), unread(SERVER_TEXT), unread("get", "weather"), unread("bad", "notes", 3)];

  it("groups the texts by server, its own instructions first, and leaves out what needs a decision", () => {
    expect(textsToRead(queue).map((group) => [group.serverId, group.changes.map(changeName)])).toEqual([
      ["notes", ["The server's own instructions", "add"]],
      ["weather", ["get"]],
    ]);
    expect(queue.filter((change) => inQueuePart(change, "blocked")).map((change) => change.toolName)).toEqual([forecast.toolName, "bad"]);
    expect(queue.filter((change) => inQueuePart(change, "all"))).toHaveLength(5);
  });

  it("is the headline only when nothing is blocked", () => {
    expect(overallStatus({ queue: [unread("add")], coverage: null, failed: false })).toMatchObject({ tone: "warning", title: "1 text to read" });
    expect(overallStatus({ queue, coverage: null, failed: false }).title).toMatch(/high-risk/);
  });

  it("names where each text stands, and keeps brackets inside a text as text", () => {
    expect(textParts("Saves a note.\n\n[draft] stays\nhere [x] too\n\n[parameters.a.description] What to save")).toEqual([
      { place: null, text: "Saves a note." },
      { place: "draft", text: "stays\nhere [x] too" },
      { place: "parameters.a.description", text: "What to save" },
    ]);
    expect(textParts("[instructions]\nUse it well.")).toEqual([{ place: "instructions", text: "Use it well." }]);
    expect(textParts("")).toEqual([]);
  });
});

describe("filterEvents", () => {
  const log: LatchEvent[] = [
    { kind: "tools_listed", at, serverId: "weather", toolCount: 2 },
    { kind: "call_blocked", at, serverId: "weather", toolName: "get_forecast", reason: "hard_block chg_1" },
    { kind: "approved", at, serverId: "notes", toolName: "read_note", changeId: "c", approvedBy: "alice@example.com" },
  ];
  it("filters by kind, server and text, case-insensitively", () => {
    expect(filterEvents(log, {})).toEqual(log);
    expect(filterEvents(log, { kind: "call_blocked" })).toEqual([log[1]]);
    expect(filterEvents(log, { server: "notes" })).toEqual([log[2]]);
    expect(filterEvents(log, { q: "  ALICE " })).toEqual([log[2]]);
    expect(filterEvents(log, { q: "forecast", server: "notes" })).toEqual([]);
  });
});

describe("toolMatches", () => {
  it("matches name, server or a capability chip", () => {
    const tool = { name: "get_forecast", serverId: "weather", capabilities: lock.servers.weather!.tools[0]!.capabilities };
    expect(toolMatches(tool, "")).toBe(true);
    expect(toolMatches(tool, "forecast")).toBe(true);
    expect(toolMatches(tool, "weath")).toBe(true);
    expect(toolMatches(tool, "zzz")).toBe(false);
  });
});
