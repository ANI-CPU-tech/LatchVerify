import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LatchEventSchema, LockFileSchema, type ClientsReport, type PendingChange } from "../../src/schema/index.js";
import { changeMatches, eventLines, pageTitle, protection } from "../../web/src/lib/format.js";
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

  it("titles the tab with the waiting changes, and exports events as JSON Lines", () => {
    expect([pageTitle("Overview", 0), pageTitle("Overview", 2)]).toEqual(["Overview · LatchVerify", "(2) Overview · LatchVerify"]);
    const events = [{ kind: "list_changed" as const, at: record.approvedAt, serverId: "a\nb" }, { kind: "list_changed" as const, at: record.approvedAt, serverId: "c" }];
    expect(eventLines(events).trimEnd().split("\n").map((line) => LatchEventSchema.parse(JSON.parse(line)))).toEqual(events);
  });
});
