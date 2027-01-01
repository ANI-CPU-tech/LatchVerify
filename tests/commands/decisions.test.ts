import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runApproveSafe, runForget, runRejectedList, runRejectedRemove } from "../../src/commands/decisions.js";
import { collectStatus, runStatus } from "../../src/commands/status.js";
import { analyzeToolList } from "../../src/proxy/analysis.js";
import { LockFileSchema, type LockFile, type McpTool, type PendingChange } from "../../src/schema/index.js";
import { readEvents } from "../../src/store/events.js";
import { serializeLockfile, writeLockfile } from "../../src/store/lockfile.js";
import { readPending, writePending } from "../../src/store/pending.js";
import { addRejection, readRejected, writeRejected } from "../../src/store/rejected.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const example = (): LockFile => LockFileSchema.parse(JSON.parse(readFileSync(join(root, "latch.lock.example"), "utf8")));
const poisoned: McpTool[] = JSON.parse(readFileSync(join(root, "tests/fixtures/poisoned-tools.json"), "utf8")).tools;
const now = new Date("2026-11-28T12:00:00.000Z");
const rugPull = (): PendingChange[] =>
  analyzeToolList("weather", { tools: poisoned }, example(), "2025-06-18", new Date("2026-10-23T09:00:00.000Z"))!.changes.map((c) => c.change);

let dir: string;
let lockfilePath: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "latch-decide-cmd-"));
  lockfilePath = join(dir, "latch.lock");
  await writeLockfile(lockfilePath, example());
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Run a command with captured, colourless output. */
async function capture(run: (output: PassThrough) => Promise<number>) {
  const output = new PassThrough();
  let text = "";
  output.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
  const code = await run(output);
  return { code, text: text.replace(/\x1b\[[0-9;]*m/g, "") };
}

const common = (output: PassThrough) => ({ lockfilePath, stateDir: dir, output, reviewer: "dev@example.com", now: () => now });

describe("latch review --approve-safe", () => {
  it("approves tier 0 and 1, logs each, and leaves tier 2 and 3", async () => {
    const [forecast, readConfig] = rugPull();
    await writePending(dir, [{ ...forecast!, tier: 0 }, readConfig!]);
    const { code, text } = await capture((output) => runApproveSafe(common(output)));
    expect(code).toBe(0);
    expect(text).toContain("✔ weather/get_forecast tier 0");
    expect(text).toContain("approved 1 low-risk change as dev@example.com");
    expect((await readPending(dir)).map((c) => c.id)).toEqual([readConfig!.id]);
    expect((await readEvents(dir)).map((e) => [e.kind, "toolName" in e ? e.toolName : ""])).toEqual([["approved", "get_forecast"]]);
  });

  it("says so when nothing is low-risk", async () => {
    await writePending(dir, rugPull());
    const { code, text } = await capture((output) => runApproveSafe(common(output)));
    expect(code).toBe(0);
    expect(text).toContain("no tier 0 or 1 changes to approve");
  });
});

describe("latch rejected", () => {
  it("lists rejections and takes one back, logging who did", async () => {
    const [forecast] = rugPull();
    await writeRejected(dir, addRejection([], forecast!, now));
    const listed = await capture((output) => runRejectedList(common(output)));
    expect(listed.text).toContain(`${forecast!.id}  weather/get_forecast  tier 3`);

    const removed = await capture((output) => runRejectedRemove({ ...common(output), changeId: forecast!.id }));
    expect(removed.code).toBe(0);
    expect(await readRejected(dir)).toEqual([]);
    expect(await readEvents(dir)).toEqual([
      { kind: "unrejected", at: now.toISOString(), serverId: "weather", toolName: "get_forecast", changeId: forecast!.id, by: "dev@example.com" },
    ]);
  });

  it("exits 1 for an unknown id", async () => {
    const { code, text } = await capture((output) => runRejectedRemove({ ...common(output), changeId: "chg_nope" }));
    expect(code).toBe(1);
    expect(text).toContain("no rejection with change id chg_nope");
  });
});

describe("latch forget", () => {
  it("removes the server and exits 1 the second time", async () => {
    const first = await capture((output) => runForget({ ...common(output), serverId: "weather" }));
    expect(first.code).toBe(0);
    expect(first.text).toContain("removed weather and its");
    const second = await capture((output) => runForget({ ...common(output), serverId: "weather" }));
    expect(second.code).toBe(1);
  });
});

describe("latch status", () => {
  const options = (output?: PassThrough) => ({
    lockfilePath,
    stateDir: dir,
    output,
    settingsPath: join(dir, "settings.json"),
    appRunning: () => false,
    clients: async () => ({
      clients: [
        {
          id: "claude-desktop" as const,
          name: "Claude Desktop",
          answer: "connected" as const,
          files: [{ path: "/x/claude_desktop_config.json" }],
          servers: [
            { id: "weather", program: "npx", linked: true, pin: "pinned" as const, tools: 2 },
            { id: "notes", program: "node", linked: false, pin: "absent" as const, tools: 0 },
          ],
          notWrapped: [],
          problems: [],
        },
      ],
    }),
  });

  it("counts the queue by tier, rejections and linked servers", async () => {
    const [forecast, readConfig] = rugPull();
    await writePending(dir, [forecast!, { ...readConfig!, tier: 1 }]);
    await writeRejected(dir, addRejection([], forecast!, now));
    const status = await collectStatus(options());
    expect(status.pending).toEqual({ total: 2, byTier: { 0: 0, 1: 1, 2: 0, 3: 1 } });
    expect(status.rejected).toBe(1);
    expect(status.lockfile.servers).toBe(Object.keys(example().servers).length);
    expect(status.clients).toEqual([{ id: "claude-desktop", name: "Claude Desktop", answer: "connected", servers: 2, linked: 1, notWrapped: 0, problems: 0 }]);
    const { code, text } = await capture((output) => runStatus(options(output)));
    expect(code).toBe(0);
    expect(text).toContain("review queue  2 changes (1 at tier 3, 1 at tier 1)");
    expect(text).toContain("1/2 servers protected");
    expect(text).toContain("app  not running");
  });

  it("exits 1 when latch.lock was edited outside LatchVerify", async () => {
    const edited = example();
    edited.servers.weather!.tools = edited.servers.weather!.tools.slice(1);
    await writeFile(lockfilePath, serializeLockfile(edited));
    const { code, text } = await capture((output) => runStatus(options(output)));
    expect(code).toBe(1);
    expect(text).toContain("was changed outside LatchVerify");
  });

  it("reports a missing lockfile", async () => {
    await rm(lockfilePath);
    const status = await collectStatus(options());
    expect(status.lockfile).toMatchObject({ integrity: "missing", servers: 0, tools: 0 });
  });
});
