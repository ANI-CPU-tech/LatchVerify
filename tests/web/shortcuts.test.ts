import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LatchEventSchema, LockFileSchema, type ClientsReport, type PendingChange } from "../../src/schema/index.js";
import { changeMatches, dayLabel, overallStatus, eventLines, clientServerStatus, pageTitle, protection, uncheckedNotes } from "../../web/src/lib/format.js";
import { shortcutFor } from "../../web/src/lib/shortcuts.js";

const press = (key: string, extra = {}) => shortcutFor({ key, altKey: false, ctrlKey: false, metaKey: false, typing: false, ...extra });

describe("shortcutFor", () => {
  it("maps the keys the help lists", () => {
    expect(["/", "?", "j", "K", "a", "Enter"].map((key) => press(key))).toEqual(["search", "help", "next", "previous", null, null]);
  });
  it("leaves keys alone while typing or with a modifier", () => {
    for (const extra of [{ typing: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) expect(press("k", extra)).toBeNull();
  });
});

const record = LockFileSchema.parse(JSON.parse(readFileSync(new URL("../../latch.lock.example", import.meta.url), "utf8"))).servers.weather!.tools[0]!;
const change: PendingChange = {
  id: "c", serverId: "weather", toolName: "get_forecast", tier: 3, detectedAt: record.approvedAt, before: record, after: record,
  capabilityDelta: { gained: [], lost: [], loosened: [] },
  findings: [{ type: "pattern", severity: "critical", message: "Hidden instruction", evidence: "x" }],
};

describe("quality-of-life helpers", () => {
  it("filters changes by every word, over tool, server, finding and tier", () => {
    for (const text of ["", "FORECAST", "weather hidden", "tier 3", "changed"]) expect(changeMatches(change, text), text).toBe(true);
    for (const text of ["tier 2", "weather missing", "new"]) expect(changeMatches(change, text), text).toBe(false);
  });

  it("counts servers latch cannot wrap as unprotected", () => {
    const server = { id: "a", program: "npx", linked: true, pin: "pinned" as const, tools: 1 };
    const base = { files: [], problems: [] };
    const report: ClientsReport = {
      clients: [
        { ...base, id: "cursor", name: "Cursor", answer: "connected", servers: [server, { ...server, id: "b" }], notWrapped: [{ id: "web", reason: "remote" }] },
        { ...base, id: "zed", name: "Zed", answer: "unasked", servers: [{ ...server, linked: false }], notWrapped: [] },
        { ...base, id: "cline", name: "Cline", answer: "connected", servers: [server], notWrapped: [] },
      ],
    };
    expect(protection(report)).toEqual({ total: 5, protected: 3, open: [{ name: "Cursor", count: 1, answer: "connected" }, { name: "Zed", count: 1, answer: "unasked" }] });
  });

  it("groups what is unchecked by whether the client is connected", () => {
    const open = [{ name: "Cursor", count: 1, answer: "connected" as const }, { name: "Zed", count: 2, answer: "unasked" as const }, { name: "Cline", count: 1, answer: "declined" as const }];
    expect(uncheckedNotes(open)).toEqual(["Not connected: Zed (2), Cline (1)", "Connected, with servers left unchecked: Cursor (1)"]);
    expect(uncheckedNotes([])).toEqual([]);
  });

  it("says why a server named like an option is not linked", () => {
    const server = { id: "-dash", program: "npx", linked: false, pin: "absent" as const, tools: 0 };
    expect(clientServerStatus(server, "connected", undefined).detail).toContain('starts with "-"');
  });

  it("titles the tab with the waiting changes, and exports events as JSON Lines", () => {
    expect([pageTitle("Overview", 0), pageTitle("Overview", 2)]).toEqual(["Overview · LatchVerify", "(2) Overview · LatchVerify"]);
    const events = [{ kind: "list_changed" as const, at: record.approvedAt, serverId: "a\nb" }, { kind: "list_changed" as const, at: record.approvedAt, serverId: "c" }];
    expect(eventLines(events).trimEnd().split("\n").map((line) => LatchEventSchema.parse(JSON.parse(line)))).toEqual(events);
  });
});

describe("overallStatus", () => {
  const all = { total: 2, protected: 2, open: [] };
  const title = (over: Partial<Parameters<typeof overallStatus>[0]>) => overallStatus({ queue: [], coverage: all, failed: false, ...over }).title;

  it("puts high-risk changes first, then the queue, then unchecked servers", () => {
    const low = { ...change, id: "l", tier: 2 as const };
    const open = { total: 3, protected: 1, open: [{ name: "Zed", count: 2, answer: "unasked" as const }] };
    expect(title({ queue: [low, change], coverage: open })).toBe("1 high-risk change blocked");
    expect(title({ queue: [low], coverage: open })).toBe("1 change to review");
    expect(title({ coverage: open })).toBe("2 servers unchecked");
  });

  it("never says all clear while something is missing", () => {
    expect(title({})).toBe("All clear");
    expect(title({ queue: null })).toBe("Checking...");
    expect(title({ coverage: null })).toBe("Checking...");
    expect(title({ coverage: null, failed: true })).toBe("Status incomplete");
    expect(title({ coverage: { total: 0, protected: 0, open: [] } })).toBe("No MCP servers found");
  });
});

describe("dayLabel", () => {
  it("names today and yesterday, and dates the rest", () => {
    const now = new Date(2027, 0, 1, 12).getTime();
    expect(dayLabel(new Date(2027, 0, 1, 1).toISOString(), now)).toBe("Today");
    expect(dayLabel(new Date(2026, 11, 31, 23).toISOString(), now)).toBe("Yesterday");
    expect(dayLabel(new Date(2026, 11, 30, 23).toISOString(), now)).toContain("2026");
    expect(dayLabel("nonsense", now)).toBe("Unknown date");
  });
});
