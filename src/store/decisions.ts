import { isAutoPass } from "../analyze/tiers.js";
import { pinnedTools, type PendingChange, type Rejection } from "../schema/index.js";
import { readLockfile, removeServer, withApproval, writeLockfile } from "./lockfile.js";
import { updatePending } from "./pending.js";
import { readRejected, writeRejected } from "./rejected.js";

/**
 * Decisions that touch several pending changes or files at once, shared by the CLI and the
 * review API. Each runs under the queue lock (updatePending), so proxies and other reviewers
 * never lose each other's writes. Callers log the events.
 */

/**
 * Approve every tier 0 and 1 change in the queue (no capability gained or loosened), in one
 * latch.lock write. A change approveLowRisk cannot record (its server is not in latch.lock) stays
 * queued. latch.lock is written before the queue, as for a single approval: a crash in between
 * leaves the changes queued, and approving them again is idempotent. With `ids`, only those of them:
 * the ones a person was shown, so that text queued meanwhile is not approved unread.
 */
export async function approveLowRisk(options: { lockfilePath: string; stateDir: string; reviewer: string; now: Date; ids?: ReadonlySet<string> }): Promise<{
  approved: PendingChange[];
  skipped: PendingChange[];
}> {
  const result = { approved: [] as PendingChange[], skipped: [] as PendingChange[] };
  await updatePending(options.stateDir, async (queue) => {
    const candidates = queue.filter((change) => isAutoPass(change.tier) && options.ids?.has(change.id) !== false);
    if (candidates.length === 0) return queue;
    let lock = await readLockfile(options.lockfilePath);
    for (const change of candidates) {
      try {
        lock = withApproval(lock, change, options.reviewer, options.now);
        result.approved.push(change);
      } catch {
        result.skipped.push(change);
      }
    }
    if (result.approved.length === 0) return queue;
    await writeLockfile(options.lockfilePath, lock);
    const done = new Set(result.approved.map((change) => change.id));
    return queue.filter((change) => !done.has(change.id));
  });
  return result;
}

/**
 * The list without the rejection of change `changeId`. Pure; the same array when none matches.
 */
export function removeRejection(list: readonly Rejection[], changeId: string): Rejection[] {
  const kept = list.filter((entry) => entry.changeId !== changeId);
  return kept.length === list.length ? (list as Rejection[]) : kept;
}

/**
 * Take back the rejection of change `changeId`. Proxies keep blocking the definition until they
 * see the server's tool list again (on restart or a list change); it is then queued for review
 * like any new definition. Resolves with the removed rejection, or undefined when there is none.
 */
export async function unreject(stateDir: string, changeId: string): Promise<Rejection | undefined> {
  let removed: Rejection | undefined;
  await updatePending(stateDir, async (queue) => {
    const list = await readRejected(stateDir);
    removed = list.find((entry) => entry.changeId === changeId);
    if (removed !== undefined) await writeRejected(stateDir, removeRejection(list, changeId));
    return queue;
  });
  return removed;
}

/**
 * Remove server `serverId` from latch.lock, with its pending changes and rejections. A client
 * that still starts it gets every call blocked as unpinned until it is linked again. Resolves
 * with what was removed, or undefined when latch.lock has no such server.
 */
export async function forgetServer(options: { lockfilePath: string; stateDir: string; serverId: string }): Promise<
  { tools: number; pending: number; rejections: number } | undefined
> {
  let result: { tools: number; pending: number; rejections: number } | undefined;
  await updatePending(options.stateDir, async (queue) => {
    const lock = await readLockfile(options.lockfilePath);
    const server = lock.servers[options.serverId];
    if (server === undefined || !Object.hasOwn(lock.servers, options.serverId)) return queue;
    await writeLockfile(options.lockfilePath, removeServer(lock, options.serverId));
    const rejected = await readRejected(options.stateDir);
    const keptRejections = rejected.filter((entry) => entry.serverId !== options.serverId);
    if (keptRejections.length !== rejected.length) await writeRejected(options.stateDir, keptRejections);
    const keptQueue = queue.filter((change) => change.serverId !== options.serverId);
    result = { tools: pinnedTools(server).length, pending: queue.length - keptQueue.length, rejections: rejected.length - keptRejections.length };
    return keptQueue.length === queue.length ? queue : keptQueue;
  });
  return result;
}
