import type { Writable } from "node:stream";
import pc from "picocolors";
import { appRunning } from "../desktop/launch.js";
import type { ClientsReport, LockFile, Settings, Tier } from "../schema/index.js";
import { pinnedTools } from "../schema/tool.js";
import { LockIntegrity, type IntegrityStatus } from "../store/integrity.js";
import { emptyLockfile, parseLockfile, readLockfileText } from "../store/lockfile.js";
import { readPending } from "../store/pending.js";
import { readRejected } from "../store/rejected.js";
import { readSettings, settingsPath } from "../store/settings.js";
import { plural, printable } from "./text.js";

export interface StatusOptions {
  lockfilePath: string;
  stateDir: string;
  json?: boolean;
  /** Where the report goes. Defaults to process.stdout. */
  output?: Writable;
  /** Directory of the integrity records. Defaults to integrityDir(). */
  integrityDir?: string;
  /** settings.json. Defaults to the one beside the per-user lockfile. */
  settingsPath?: string;
  /** Whether the app runs. Defaults to appRunning(). */
  appRunning?: () => boolean;
  /** The MCP clients on this machine. Defaults to clientsReport() (ui/clients.ts). */
  clients?: (lock: LockFile, settings: Settings) => Promise<ClientsReport>;
}

/** What `latch status --json` prints. Names and counts only: never a server's arguments or env. */
export interface StatusReport {
  lockfile: { path: string; integrity: IntegrityStatus | "missing"; servers: number; tools: number };
  pending: { total: number; byTier: Record<`${Tier}`, number> };
  rejected: number;
  clients: Array<{ id: string; name: string; answer: string; servers: number; linked: number; notWrapped: number; problems: number }>;
  app: { running: boolean };
}

const INTEGRITY_TEXT: Record<StatusReport["lockfile"]["integrity"], string> = {
  trusted: pc.green("matches what LatchVerify last wrote"),
  unrecorded: pc.yellow("has no integrity record yet"),
  untrusted: pc.red("was changed outside LatchVerify: run `latch lock status`"),
  missing: pc.yellow("does not exist yet: run `latch setup`"),
};

/** Everything `latch status` reports, read from disk without changing anything. */
export async function collectStatus(options: StatusOptions): Promise<StatusReport> {
  const text = await readLockfileText(options.lockfilePath);
  const lock = text === undefined ? undefined : parseLockfile(options.lockfilePath, text);
  const integrity = text === undefined ? "missing" : await new LockIntegrity(options.lockfilePath, options.integrityDir).check(text);
  const servers = lock ? Object.values(lock.servers) : [];
  const queue = await readPending(options.stateDir);
  const byTier = { 0: 0, 1: 0, 2: 0, 3: 0 } as Record<`${Tier}`, number>;
  for (const change of queue) byTier[`${change.tier}`]++;

  const settings = await readSettings(options.settingsPath ?? settingsPath());
  const report = await (options.clients ?? (await import("../ui/clients.js")).clientsReport)(lock ?? emptyLockfile(), settings);
  return {
    lockfile: { path: options.lockfilePath, integrity, servers: servers.length, tools: servers.reduce((sum, server) => sum + pinnedTools(server).length, 0) },
    pending: { total: queue.length, byTier },
    rejected: (await readRejected(options.stateDir)).length,
    clients: report.clients.map((client) => ({
      id: client.id,
      name: client.name,
      answer: client.answer,
      servers: client.servers.length,
      linked: client.servers.filter((server) => server.linked).length,
      notWrapped: client.notWrapped.length,
      problems: client.problems.length,
    })),
    app: { running: (options.appRunning ?? (() => appRunning()))() },
  };
}

/**
 * `latch status`: one screen on the lockfile and its integrity, the review queue by tier,
 * rejections, each MCP client found and whether the app runs. Read-only. Resolves with 0, or 1
 * when latch.lock was changed outside LatchVerify.
 */
export async function runStatus(options: StatusOptions): Promise<number> {
  const out = options.output ?? process.stdout;
  const say = (line = "") => void out.write(`${line}\n`);
  const status = await collectStatus(options);
  const code = status.lockfile.integrity === "untrusted" ? 1 : 0;
  if (options.json) {
    say(JSON.stringify(status, null, 2));
    return code;
  }

  const { lockfile, pending } = status;
  say(`${pc.bold("latch.lock")}  ${printable(lockfile.path)}`);
  say(`  ${INTEGRITY_TEXT[lockfile.integrity]}`);
  if (lockfile.integrity !== "missing") say(`  ${plural(lockfile.servers, "server")}, ${plural(lockfile.tools, "tool")} pinned`);

  say();
  const tiers = ([3, 2, 1, 0] as const).filter((tier) => pending.byTier[tier] > 0).map((tier) => {
    const text = `${pending.byTier[tier]} at tier ${tier}`;
    return tier === 3 ? pc.red(text) : tier === 2 ? pc.yellow(text) : text;
  });
  say(`${pc.bold("review queue")}  ${pending.total === 0 ? pc.green("empty") : `${plural(pending.total, "change")} (${tiers.join(", ")}): run \`latch review\``}`);
  if (status.rejected > 0) say(`  ${plural(status.rejected, "rejected definition")} kept blocked: \`latch rejected\` lists them`);

  say();
  say(pc.bold("MCP clients"));
  if (status.clients.length === 0) say(pc.dim("  none found on this machine"));
  for (const client of status.clients) {
    const answer = client.answer === "connected" ? pc.green("connected") : client.answer === "declined" ? pc.dim("not connected") : pc.yellow("not asked: run `latch setup`");
    const servers = client.answer === "connected" ? `${client.linked}/${plural(client.servers, "server")} protected` : plural(client.servers, "server");
    const open = client.notWrapped > 0 ? pc.yellow(`, ${client.notWrapped} more latch cannot protect`) : "";
    const problems = client.problems > 0 ? pc.red(`, ${plural(client.problems, "problem")}`) : "";
    say(`  ${printable(client.name).padEnd(24)} ${answer}, ${servers}${open}${problems}`);
  }

  say();
  say(`${pc.bold("app")}  ${status.app.running ? pc.green("running") : pc.dim("not running")}`);
  return code;
}
