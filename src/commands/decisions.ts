import type { Writable } from "node:stream";
import pc from "picocolors";
import { appendEvent, appendEvents, type LatchEvent } from "../store/events.js";
import { approveLowRisk, forgetServer, unreject } from "../store/decisions.js";
import { readRejected } from "../store/rejected.js";
import { defaultReviewer } from "../ui/server.js";
import { plural, printable } from "./text.js";

interface CommonOptions {
  lockfilePath: string;
  stateDir: string;
  /** Where the report goes. Defaults to process.stdout. */
  output?: Writable;
  /** Who decisions are recorded as. Defaults to defaultReviewer(). */
  reviewer?: string;
  /** Clock for timestamps. Defaults to the system clock. */
  now?: () => Date;
}

const writer = (options: CommonOptions) => {
  const out = options.output ?? process.stdout;
  return (line = "") => void out.write(`${line}\n`);
};

const reviewerOf = (options: CommonOptions, command: string): string => {
  const reviewer = (options.reviewer ?? defaultReviewer()).trim();
  if (reviewer === "") throw new Error(`${command}: no reviewer name; set LATCH_REVIEWER or git config user.email`);
  return reviewer;
};

/** Record an event without failing the decision, which is already saved. */
async function logEvent(stateDir: string, event: LatchEvent): Promise<void> {
  try {
    await appendEvent(stateDir, event);
  } catch (error) {
    process.stderr.write(`[latch] could not log the ${event.kind} event: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

/** logEvent for several events, in one write. */
async function logEvents(stateDir: string, events: readonly LatchEvent[]): Promise<void> {
  try {
    await appendEvents(stateDir, events);
  } catch (error) {
    process.stderr.write(`[latch] could not log ${events.length} event(s): ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

/**
 * `latch review --approve-safe`: approve every tier 0 and 1 change in the queue at once (no
 * capability gained or loosened). Tier 2 and 3 changes are left for one-by-one review.
 * Resolves with 0, or 1 when a change could not be recorded.
 */
export async function runApproveSafe(options: CommonOptions): Promise<number> {
  const say = writer(options);
  const reviewer = reviewerOf(options, "latch review --approve-safe");
  const now = (options.now ?? (() => new Date()))();
  const { approved, skipped } = await approveLowRisk({ lockfilePath: options.lockfilePath, stateDir: options.stateDir, reviewer, now });
  await logEvents(
    options.stateDir,
    approved.map((change) => ({
      kind: "approved",
      at: now.toISOString(),
      serverId: change.serverId,
      toolName: change.toolName,
      changeId: change.id,
      approvedBy: reviewer,
    })),
  );
  for (const change of approved) {
    say(`  ${pc.green("✔")} ${printable(`${change.serverId}/${change.toolName}`)} ${pc.dim(`tier ${change.tier}`)}`);
  }
  for (const change of skipped) {
    say(`  ${pc.yellow("!")} ${printable(`${change.serverId}/${change.toolName}`)}: its server is not in latch.lock; left in the queue`);
  }
  if (approved.length === 0 && skipped.length === 0) say("no tier 0 or 1 changes to approve");
  else say(`approved ${plural(approved.length, "low-risk change")} as ${printable(reviewer)}; tier 2 and 3 changes still need \`latch review\``);
  if (approved.length > 0) say(`next: commit ${printable(options.lockfilePath)} and open a pull request, so the approval is reviewed`);
  return skipped.length > 0 ? 1 : 0;
}

/** `latch rejected`: list the rejected definitions, newest first. Resolves with 0. */
export async function runRejectedList(options: CommonOptions): Promise<number> {
  const say = writer(options);
  const list = await readRejected(options.stateDir);
  if (list.length === 0) {
    say(pc.green("no rejected definitions"));
    return 0;
  }
  say(pc.bold(`${plural(list.length, "rejected definition")}; calls to these stay blocked while the server serves them`));
  for (const entry of [...list].reverse()) {
    say(`  ${pc.dim(entry.changeId)}  ${printable(`${entry.serverId}/${entry.toolName}`)}  ${pc.dim(`tier ${entry.tier}, rejected ${entry.rejectedAt}`)}`);
  }
  say(`take one back with \`latch rejected remove <change id>\``);
  return 0;
}

/**
 * `latch rejected remove <change id>`: take back a rejection. The definition stays blocked until
 * a proxy sees the server's tool list again, then waits in the review queue. Resolves with 0, or
 * 1 when no rejection has that id.
 */
export async function runRejectedRemove(options: CommonOptions & { changeId: string }): Promise<number> {
  const say = writer(options);
  const reviewer = reviewerOf(options, "latch rejected remove");
  const removed = await unreject(options.stateDir, options.changeId);
  if (removed === undefined) {
    say(pc.red(`no rejection with change id ${printable(options.changeId)}; \`latch rejected\` lists them`));
    return 1;
  }
  await logEvent(options.stateDir, {
    kind: "unrejected",
    at: (options.now ?? (() => new Date()))().toISOString(),
    serverId: removed.serverId,
    toolName: removed.toolName,
    changeId: removed.changeId,
    by: reviewer,
  });
  say(`${pc.green("✔")} took back the rejection of ${printable(`${removed.serverId}/${removed.toolName}`)}`);
  say("its calls stay blocked until the server's proxy restarts or the tool list changes; it is then queued for `latch review`");
  return 0;
}

/**
 * `latch forget <server>`: remove a server from latch.lock with its pending changes and
 * rejections. Client configs are not touched. Resolves with 0, or 1 when latch.lock has no such server.
 */
export async function runForget(options: CommonOptions & { serverId: string }): Promise<number> {
  const say = writer(options);
  const removed = await forgetServer({ lockfilePath: options.lockfilePath, stateDir: options.stateDir, serverId: options.serverId });
  if (removed === undefined) {
    say(pc.red(`${printable(options.lockfilePath)} has no server ${printable(options.serverId)}`));
    return 1;
  }
  const extra = [
    removed.pending > 0 ? plural(removed.pending, "pending change") : "",
    removed.rejections > 0 ? plural(removed.rejections, "rejection") : "",
  ].filter(Boolean);
  say(`${pc.green("✔")} removed ${printable(options.serverId)} and its ${plural(removed.tools, "pinned tool")} from ${printable(options.lockfilePath)}${extra.length > 0 ? `, with ${extra.join(" and ")}` : ""}`);
  say("a client that still starts it gets every call blocked until it is linked again (`latch setup`, `latch add`)");
  return 0;
}
