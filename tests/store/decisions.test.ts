import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyzeToolList } from "../../src/proxy/analysis.js";
import { LockFileSchema, type LockFile, type McpTool, type PendingChange } from "../../src/schema/index.js";
import { approveLowRisk, forgetServer, removeRejection, unreject } from "../../src/store/decisions.js";
import { findRecord, readLockfile, writeLockfile } from "../../src/store/lockfile.js";
import { readPending, writePending } from "../../src/store/pending.js";
import { addRejection, readRejected, writeRejected } from "../../src/store/rejected.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const example = (): LockFile => LockFileSchema.parse(JSON.parse(readFileSync(join(root, "latch.lock.example"), "utf8")));
const poisoned: McpTool[] = JSON.parse(readFileSync(join(root, "tests/fixtures/poisoned-tools.json"), "utf8")).tools;
const now = new Date("2026-11-28T12:00:00.000Z");

/** The rug pull's changes: get_forecast, read_config, run_diagnostics, sync_alerts. */
const rugPull = (): PendingChange[] =>
  analyzeToolList("weather", { tools: poisoned }, example(), "2025-06-18", new Date("2026-10-23T09:00:00.000Z"))!.changes.map((c) => c.change);

let dir: string;
let lockfilePath: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "latch-decisions-"));
  lockfilePath = join(dir, "latch.lock");
  await writeLockfile(lockfilePath, example());
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("approveLowRisk", () => {
  it("approves tier 0 and 1 changes in one write and leaves tier 2 and 3 queued", async () => {
    const [forecast, readConfig, diagnostics] = rugPull();
    const safe = { ...forecast!, tier: 0 as const };
    const narrowed = { ...readConfig!, tier: 1 as const };
    await writePending(dir, [safe, narrowed, diagnostics!]);

    const { approved, skipped } = await approveLowRisk({ lockfilePath, stateDir: dir, reviewer: "dev@example.com", now });

    expect(approved.map((c) => c.toolName)).toEqual(["get_forecast", "read_config"]);
    expect(skipped).toEqual([]);
    expect((await readPending(dir)).map((c) => c.id)).toEqual([diagnostics!.id]);
    const lock = await readLockfile(lockfilePath);
    expect(findRecord(lock, "weather", "get_forecast")?.hashes.composite).toBe(safe.after.hashes.composite);
    expect(findRecord(lock, "weather", "get_forecast")?.approvedBy).toBe("dev@example.com");
  });

  it("approves only the changes named, so text queued meanwhile is not approved unread", async () => {
    const [forecast, readConfig] = rugPull();
    await writePending(dir, [{ ...forecast!, tier: 0 as const }, { ...readConfig!, tier: 0 as const }]);
    const { approved } = await approveLowRisk({ lockfilePath, stateDir: dir, reviewer: "dev@example.com", now, ids: new Set([forecast!.id]) });
    expect(approved.map((c) => c.id)).toEqual([forecast!.id]);
    expect((await readPending(dir)).map((c) => c.id)).toEqual([readConfig!.id]);
  });

  it("leaves a change it cannot record queued", async () => {
    const orphan = { ...rugPull()[0]!, tier: 0 as const, serverId: "gone" };
    orphan.after = { ...orphan.after, serverId: "gone" } as PendingChange["after"];
    await writePending(dir, [orphan]);
    const { approved, skipped } = await approveLowRisk({ lockfilePath, stateDir: dir, reviewer: "dev@example.com", now });
    expect(approved).toEqual([]);
    expect(skipped.map((c) => c.id)).toEqual([orphan.id]);
    expect(await readPending(dir)).toHaveLength(1);
  });

  it("does nothing on a queue with no low-risk change", async () => {
    await writePending(dir, rugPull());
    const before = readFileSync(lockfilePath, "utf8");
    expect(await approveLowRisk({ lockfilePath, stateDir: dir, reviewer: "dev@example.com", now })).toEqual({ approved: [], skipped: [] });
    expect(readFileSync(lockfilePath, "utf8")).toBe(before);
  });
});

describe("unreject", () => {
  it("removes only the named rejection", async () => {
    const [forecast, readConfig] = rugPull();
    await writeRejected(dir, addRejection(addRejection([], forecast!, now), readConfig!, now));
    expect((await unreject(dir, forecast!.id))?.toolName).toBe("get_forecast");
    expect((await readRejected(dir)).map((r) => r.changeId)).toEqual([readConfig!.id]);
  });

  it("resolves undefined for an unknown id and writes nothing", async () => {
    expect(await unreject(dir, "chg_nope")).toBeUndefined();
    expect(await readRejected(dir)).toEqual([]);
  });

  it("removeRejection keeps the same list when nothing matches", () => {
    const list = addRejection([], rugPull()[0]!, now);
    expect(removeRejection(list, "chg_nope")).toBe(list);
  });
});

describe("forgetServer", () => {
  it("drops the server, its queue entries and rejections, and keeps the rest", async () => {
    const [forecast, readConfig] = rugPull();
    const other = { ...readConfig!, id: "chg_other", serverId: "other" };
    await writePending(dir, [forecast!, other]);
    await writeRejected(dir, addRejection(addRejection([], readConfig!, now), other, now));

    const tools = example().servers.weather!.tools.length;
    expect(await forgetServer({ lockfilePath, stateDir: dir, serverId: "weather" })).toEqual({ tools, pending: 1, rejections: 1 });
    expect(Object.keys((await readLockfile(lockfilePath)).servers)).not.toContain("weather");
    expect((await readPending(dir)).map((c) => c.id)).toEqual(["chg_other"]);
    expect((await readRejected(dir)).map((r) => r.serverId)).toEqual(["other"]);
  });

  it("resolves undefined for a server latch.lock does not have", async () => {
    expect(await forgetServer({ lockfilePath, stateDir: dir, serverId: "toString" })).toBeUndefined();
    expect(await forgetServer({ lockfilePath, stateDir: dir, serverId: "nope" })).toBeUndefined();
  });
});
