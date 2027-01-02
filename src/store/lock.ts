import { randomUUID } from "node:crypto";
import { readlinkSync } from "node:fs";
import { link, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

/** A lock file not touched for this long is taken to be left behind by a process that crashed. */
export const STALE_LOCK_MS = 10_000;

const RETRY_MS = 20;

/**
 * Run `task` while holding an exclusive lock on `path`, a file created for the purpose, and
 * remove it afterwards, whether `task` succeeds or throws.
 *
 * The lock file holds its owner's process id, machine and a random part. A lock whose process is gone
 * is stale at once; the rest is for owners that cannot be looked up (another machine or container,
 * or a process id used again). While `task` runs, the holder touches the file four
 * times per `staleMs`, so only a lock whose holder died goes stale by age. A waiter takes a stale lock over by
 * renaming it to a private name (only one waiter can win that rename) and checking that the
 * renamed file still holds the token it judged stale; if a live holder's lock was caught instead,
 * it is linked back. Release removes the file only while it still holds the holder's own token.
 */
export async function withFileLock<T>(path: string, task: () => Promise<T>, { staleMs = STALE_LOCK_MS } = {}): Promise<T> {
  const token = await acquire(path, staleMs);
  const heartbeat = setInterval(() => {
    const now = new Date();
    utimes(path, now, now).catch(() => {});
  }, staleMs / 4);
  heartbeat.unref();
  try {
    return await task();
  } finally {
    clearInterval(heartbeat);
    if ((await readToken(path)) === token) await rm(path, { force: true });
  }
}

async function acquire(path: string, staleMs: number): Promise<string> {
  const token = `${process.pid}@${MACHINE}:${randomUUID()}`;
  for (;;) {
    // Only when it looks free: a waiter would otherwise write a draft on every try.
    if ((await readToken(path)) === undefined && (await create(path, token))) return token;
    const age = await stat(path).then(
      (info) => Date.now() - info.mtimeMs,
      () => 0,
    );
    if (age > staleMs || (await holderIsGone(path))) await takeOver(path, staleMs);
    else await sleep(RETRY_MS);
  }
}

/**
 * Create the lock with its token already in it: written beside it first, then linked into place, so
 * a process killed in between never leaves a lock that does not say whose it is. False when the
 * lock exists.
 */
async function create(path: string, token: string): Promise<boolean> {
  const draft = `${path}.${randomUUID()}.new`;
  try {
    await writeFile(draft, token, { flag: "wx" });
    await link(draft, path);
    return true;
  } catch (error) {
    if (isErrno(error, "EEXIST")) return false;
    // FAT and some network drives have no links: create the lock itself.
    if (!["EPERM", "ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EINVAL", "EMLINK", "EISDIR", "UNKNOWN"].some((code) => isErrno(error, code))) throw error;
    try {
      await writeFile(path, token, { flag: "wx" });
      return true;
    } catch (fallback) {
      if (isErrno(fallback, "EEXIST")) return false;
      throw fallback;
    }
  } finally {
    await rm(draft, { force: true });
  }
}

/** Remove a stale lock at `path`, making sure it is the stale one that goes. */
async function takeOver(path: string, staleMs: number): Promise<void> {
  const stale = await readToken(path);
  if (stale === undefined) return;
  // Judged again with the token in hand: a new holder may have replaced the lock since.
  const age = await stat(path).then((info) => Date.now() - info.mtimeMs, () => 0);
  if (age <= staleMs && !isGone(stale)) return;
  const moved = `${path}.${randomUUID()}.stale`;
  try {
    await rename(path, moved);
  } catch (error) {
    if (isErrno(error, "ENOENT")) return; // Another waiter took it over first.
    throw error;
  }
  if ((await readToken(moved)) !== stale) {
    // A waiter removed the stale lock and a new holder created this one meanwhile: give it back.
    await link(moved, path).catch(() => {});
  }
  await rm(moved, { force: true });
}

/** Where a process id means the same process: this machine, and on Linux this container. */
const MACHINE = (() => {
  try {
    return `${hostname()}/${readlinkSync("/proc/self/ns/pid")}`;
  } catch {
    return hostname();
  }
})();

async function holderIsGone(path: string): Promise<boolean> {
  const token = await readToken(path);
  return token !== undefined && isGone(token);
}

/** True when `token` names a process of this machine that no longer runs. */
function isGone(token: string): boolean {
  const at = token.indexOf("@");
  const pid = Number(token.slice(0, at));
  if (at < 1 || !Number.isInteger(pid) || pid < 1 || !token.startsWith(`${MACHINE}:`, at + 1)) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // EPERM: it runs, as another user.
    return isErrno(error, "ESRCH");
  }
}

async function readToken(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}
