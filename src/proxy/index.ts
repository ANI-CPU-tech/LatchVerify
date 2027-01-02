import { stat } from "node:fs/promises";
import { constants } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import type { LlmOptions } from "../analyze/llm.js";
import type { LogLevel } from "../config/env.js";
import { createLogger } from "../log.js";
import type { LockFile } from "../schema/index.js";
import { appendEvent } from "../store/events.js";
import { ApprovedDefinitions } from "../store/approved.js";
import { LockIntegrity } from "../store/integrity.js";
import { emptyLockfile, parseLockfile, pinFirstRun, readLockfileText, writeLockfile } from "../store/lockfile.js";
import { PENDING_FILE, readPending, withStateLock } from "../store/pending.js";
import { defaultReviewer } from "../config/reviewer.js";
import { programName } from "../analyze/hash.js";
import { REJECTED_FILE, readRejected } from "../store/rejected.js";
import { buildBlockError } from "./blocker.js";
import { routeFrame, verifyTools, type InterceptDecision, type InterceptorContext } from "./interceptor.js";
import {
  MAX_LINE_BYTES,
  idFromEdges,
  isRequest,
  isResponse,
  readFrames,
  serialize,
  spawnUpstream,
  writeLine,
  type Direction,
  type Frame,
  type JsonRpcMessage,
} from "./transport.js";

export interface ProxyOptions {
  /** Key of this server in latch.lock. */
  serverId: string;
  /** Real server executable and arguments. */
  command: string;
  args: string[];
  lockfilePath: string;
  stateDir: string;
  /** The MCP client's side of the connection. Defaults to process.stdin and process.stdout. */
  input?: Readable;
  output?: Writable;
  /** How long client frames are held waiting for the server's tools to be verified. */
  holdTimeoutMs?: number;
  /** Run the LLM advisory pass on new and changed tools with these options. Off when absent. */
  llm?: LlmOptions;
  /** Longest line accepted from either side. Defaults to MAX_LINE_BYTES. */
  maxLineBytes?: number;
  /** How long the server gets to exit before the next, harder signal. Defaults to EXIT_GRACE_MS. */
  exitGraceMs?: number;
  /** Least severe diagnostics written to stderr (LATCH_LOG_LEVEL). Defaults to info. */
  logLevel?: LogLevel;
}

/** Default for ProxyOptions.holdTimeoutMs. */
const DEFAULT_HOLD_TIMEOUT_MS = 10_000;

/** Default for ProxyOptions.exitGraceMs. */
const EXIT_GRACE_MS = 5_000;

/**
 * Bytes waiting to be written to one side, or to be routed there, at which the proxy stops reading
 * the other. It reads on once half are gone, so a side that stops reading holds up the one that
 * writes, as it would without a proxy between them, instead of filling memory.
 */
const MAX_WAITING_BYTES = 8 * 1024 * 1024;

/** How long one look at latch.lock and the queue serves calls that were already waiting. */
const REFRESH_REUSE_MS = 50;
/** How often an idle proxy looks for a decision on a change that waits for one. */
const DECISION_POLL_MS = 2_000;

/** Signals passed on to the real server. The proxy itself exits when the server does. */
const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Run the stdio proxy until the real server exits. Resolves with its exit code (128 + the signal
 * number when a signal ended it).
 *
 * Loads latch.lock, the pending queue and the rejections (a malformed file rejects: the proxy
 * fails closed rather than run without its state), spawns the server, and routes every line from both sides
 * through routeFrame(), then applies the decision: forward the raw line, write a rewritten
 * message, reply to the sender, or drop. Messages the interceptor sends on its own follow the
 * frame that caused them.
 *
 * Frames from both directions go through one queue in arrival order, so a tools/call that
 * arrives after a tools/list response is always checked against that list's analysis. Writes
 * keep their order per side and do not hold up routing.
 *
 * A tools/call that arrives while the server's tools are unverified (before the first tools/list
 * is analyzed, or after list_changed) is held, with every later tools/call, cancellation and the
 * end of the client's input, until a list has been analyzed. Clients that pipeline requests thus
 * get their calls checked against the right definitions instead of refused. Every other client
 * frame passes meanwhile, above all the client's answers to the server's own requests
 * (roots/list, sampling): holding those could stall a server that waits for them before it lists
 * its tools. Server frames keep flowing too. After `holdTimeoutMs` the held frames are routed
 * anyway, and calls still unverified are blocked.
 *
 * latch.lock, the queue and the rejections are re-read whenever they change on disk, so an
 * approval or rejection made with `latch review` applies to the next tools/call without
 * restarting the proxy. A latch.lock whose content LatchVerify did not write (LockIntegrity) is
 * not adopted: the proxy keeps the version it already trusts (at start, the copy LatchVerify last
 * wrote, or an empty lockfile, which blocks every call), and logs a lock_tampered event.
 *
 * When the client closes its input, the server's stdin is closed once everything queued for
 * it is written; when writing to the client fails, the server is sent SIGTERM. A side that stops
 * reading is waited for, and the other is not read meanwhile (MAX_WAITING_BYTES); once the proxy is
 * to stop and the server is gone, only for `exitGraceMs`. A line longer than `maxLineBytes` is
 * dropped, and the request it was or answered fails with an error. SIGINT, SIGTERM and SIGHUP are passed on to the
 * server. A server that has not exited `exitGraceMs` after its stdin closed is sent SIGTERM, and
 * one still running `exitGraceMs` after any signal is sent SIGKILL, so the proxy never waits on a
 * server forever. If the proxy's own process exits first, the server is killed with it. Only JSON-RPC is written to `output`; diagnostics go to
 * stderr and the event log.
 *
 * @throws Error when latch.lock or the queue is malformed, or the server cannot be started.
 */
export async function startProxy(options: ProxyOptions): Promise<number> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const logger = createLogger(options.logLevel);
  const log = logger.info;

  const pendingPath = join(options.stateDir, PENDING_FILE);
  const integrity = new LockIntegrity(options.lockfilePath);
  // Once a record has vouched for latch.lock, a missing record later means it was removed.
  let recorded = false;
  const logLockEvent = (kind: "lock_tampered" | "lock_unrecorded") =>
    appendEvent(options.stateDir, { kind, at: new Date().toISOString(), serverId: options.serverId, path: options.lockfilePath }).catch((error: unknown) =>
      logger.error(`could not write the event log: ${error instanceof Error ? error.message : String(error)}`),
    );
  /**
   * latch.lock as it is on disk, if LatchVerify wrote it (or a person accepted it); `fallback`
   * when the content is one the integrity record does not vouch for. Logged and recorded once
   * per change on disk.
   */
  const loadLockfile = async (fallback: () => Promise<LockFile>): Promise<LockFile> => {
    let text = await readLockfileText(options.lockfilePath);
    if (text === undefined) return emptyLockfile();
    let status = await integrity.check(text);
    if (status === "untrusted") {
      // A write may have finished between reading the file and reading its record: look again.
      const again = await readLockfileText(options.lockfilePath);
      if (again !== undefined && again !== text) {
        text = again;
        status = await integrity.check(text);
      }
    }
    if (status === "trusted" || (status === "unrecorded" && !recorded)) {
      const lock = parseLockfile(options.lockfilePath, text);
      if (status === "trusted") recorded = true;
      else {
        logger.warn(`${options.lockfilePath} has no integrity record: normal for a new or freshly cloned lockfile, otherwise its record was removed. Check it with \`latch lock status\`, then run \`latch lock accept\``);
        await logLockEvent("lock_unrecorded");
      }
      return lock;
    }
    logger.warn(
      `${options.lockfilePath} was changed outside LatchVerify; keeping the last version it trusted. Run \`latch lock accept\` if the edit was yours, or \`latch lock restore\``,
    );
    await logLockEvent("lock_tampered");
    return fallback();
  };

  // Stamp before reading: a change that lands in between is picked up by the next refresh.
  // The integrity record is part of the stamp: `latch lock accept` changes trust, not the file.
  const lockStampNow = async () => `${await fileStamp(options.lockfilePath)}|${await fileStamp(integrity.recordPath)}`;
  let lockStamp = await lockStampNow();
  const lockfile = await loadLockfile(async () => {
    // Nothing trusted in memory yet: the copy LatchVerify last wrote, or nothing pinned at all.
    const good = await integrity.lastGood();
    return good === undefined ? emptyLockfile() : parseLockfile(options.lockfilePath, good);
  });
  let pendingStamp = await fileStamp(pendingPath);
  const pending = await readPending(options.stateDir);
  const rejectedPath = join(options.stateDir, REJECTED_FILE);
  let rejectedStamp = await fileStamp(rejectedPath);
  const rejected = await readRejected(options.stateDir);
  if (!Object.hasOwn(lockfile.servers, options.serverId)) {
    log(`server "${options.serverId}" is not in ${options.lockfilePath}; its tool calls stay blocked until it is pinned`);
  }

  // The program only: arguments may hold a key (`--token ...`), and logs end up in bug reports.
  logger.debug(`starting ${options.serverId}: ${programName(options.command)} with ${options.args.length} argument(s)`);
  const child = spawnUpstream(options.command, options.args);
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (error) => reject(new Error(`could not start ${options.command}: ${error.message}`, { cause: error })));
  });
  child.on("error", (error) => logger.error(`server process error: ${error.message}`));
  const exited = new Promise<[number | null, NodeJS.Signals | null]>((resolve) =>
    child.once("close", (code, signal) => resolve([code, signal])),
  );

  const exitGraceMs = options.exitGraceMs ?? EXIT_GRACE_MS;
  /** Set once the client closed its input or a signal was passed on: the proxy should not outlive the server by much. */
  let stopping = false;
  let escalation: NodeJS.Timeout | undefined;
  let running = true;
  void exited.then(() => {
    running = false;
    clearTimeout(escalation);
  });
  /** Send `signal` now, and SIGKILL if the server is still running after the grace period. */
  const signalServer = (signal: NodeJS.Signals) => {
    stopping = true;
    if (!running) return;
    child.kill(signal);
    clearTimeout(escalation);
    escalation = setTimeout(() => {
      if (!running) return;
      logger.warn(`the server is still running ${exitGraceMs} ms after ${signal}; sending SIGKILL`);
      child.kill("SIGKILL");
    }, exitGraceMs);
  };
  const killWithProxy = () => {
    if (running) child.kill("SIGKILL");
  };
  process.once("exit", killWithProxy);

  const serverBound = backlog(input);
  const clientBound = backlog(child.stdout);
  const toServer = lineWriter(child.stdin, serverBound, (error) => logger.error(`could not write to the server: ${error.message}`));
  const toClient = lineWriter(output, clientBound, (error) => {
    logger.warn(`could not write to the client (${error.message}); stopping the server`);
    signalServer("SIGTERM");
  });
  /** Resolves when the server is gone, the proxy is to stop, and the client has read nothing for exitGraceMs. */
  const abandoned = new Promise<void>((resolve) => {
    const watchClient = () => {
      let written = toClient.written();
      const timer = setInterval(() => {
        if (!stopping) return;
        if (toClient.written() === written && clientBound.waiting() > 0) {
          clearInterval(timer);
          logger.warn(`the client stopped reading; giving up on ${clientBound.waiting()} bytes of output`);
          resolve();
        }
        written = toClient.written();
      }, exitGraceMs);
      timer.unref();
    };
    if (child.exitCode !== null || child.signalCode !== null) watchClient();
    else child.once("exit", watchClient);
  });

  const outbox: JsonRpcMessage[] = [];
  /** Messages of the proxy's own for the client, written after the frame being routed. */
  const clientOutbox: JsonRpcMessage[] = [];
  /** The client has fetched the tools, so it holds a list that an approval can outdate. */
  let clientListed = false;
  /** The client sent something since refresh() last read the files, so what it read may be older than a call. */
  let arrivedSinceRefresh = true;
  let refreshedAt = -Infinity;
  const ctx: InterceptorContext = {
    serverId: options.serverId,
    lockfile,
    pending,
    rejected,
    inflight: new Map(),
    specVersion: null,
    stateDir: options.stateDir,
    observed: new Map(),
    approved: new ApprovedDefinitions(options.lockfilePath, options.serverId),
    verified: false,
    ownRequests: new Map(),
    // Loaded only when the advisory pass is on, so a proxy without it never holds the LLM client.
    advise: options.llm === undefined ? undefined : async (tool, cached) => (await import("../analyze/llm.js")).runAdvisory(tool, options.llm!, cached),
    sendToServer: (message) => void outbox.push(message),
    pinFirstRun: (changes) =>
      withStateLock(options.stateDir, async () => {
        // Re-read under the lock, trusted only: a latch.lock edited outside LatchVerify must not
        // be able to mark a server for trust on first use and get its tools approved, and neither
        // can one whose record was removed. Linking always writes a record, so nothing legitimate
        // reaches this with none.
        const text = await readLockfileText(options.lockfilePath);
        if (text === undefined) return undefined;
        if ((await integrity.check(text)) !== "trusted") {
          log(`${options.serverId}: not pinning its first run, because ${options.lockfilePath} has no record vouching for it; its tools wait for review`);
          return undefined;
        }
        const current = parseLockfile(options.lockfilePath, text);
        // Another proxy of the same server (a second client) pinned it meanwhile: use its pins.
        if (current.servers[options.serverId]?.trustOnFirstUse !== true) return current;
        const outcome = pinFirstRun(current, options.serverId, changes, defaultReviewer(), new Date());
        await writeLockfile(options.lockfilePath, outcome.lock);
        lockStamp = await lockStampNow();
        log(
          `${options.serverId}: first run, so its tools were pinned (trust on first use): ${outcome.pinned.join(", ") || "none"}` +
            (outcome.held.length > 0 ? `; held for review: ${outcome.held.join(", ")}` : ""),
        );
        return outcome.lock;
      }).catch((error: unknown) => {
        logger.error(`could not pin ${options.serverId} on its first run: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      }),
    refresh: async (now = false) => {
      // Calls that arrived together share one look: each of them was sent before it.
      if (!now && !arrivedSinceRefresh && performance.now() - refreshedAt < REFRESH_REUSE_MS) return;
      arrivedSinceRefresh = false;
      refreshedAt = performance.now();
      // The queue, then the rejections, then latch.lock: a decision writes them in the opposite
      // order, so a change seen gone from the queue is always seen approved or rejected too.
      const nextPending = await fileStamp(pendingPath).catch(() => pendingStamp);
      if (nextPending !== pendingStamp) {
        pendingStamp = nextPending;
        try {
          ctx.pending = await readPending(options.stateDir);
          logger.debug(`reloaded the pending queue (${ctx.pending.length} changes)`);
        } catch (error) {
          logger.warn(`kept the previous pending queue: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const nextRejected = await fileStamp(rejectedPath).catch(() => rejectedStamp);
      if (nextRejected !== rejectedStamp) {
        rejectedStamp = nextRejected;
        try {
          ctx.rejected = await readRejected(options.stateDir);
          logger.debug(`reloaded the rejections (${ctx.rejected.length})`);
        } catch (error) {
          logger.warn(`kept the previous rejections: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const nextLock = await lockStampNow().catch(() => lockStamp);
      if (nextLock !== lockStamp) {
        // Advance the stamp even on failure: a bad file is reported once, not on every call.
        lockStamp = nextLock;
        try {
          const current = ctx.lockfile;
          ctx.lockfile = await loadLockfile(async () => current);
          // An approval changes what the client may see: have it fetch the list again.
          const pins = (lock: LockFile) => (Object.hasOwn(lock.servers, options.serverId) ? lock.servers[options.serverId]!.tools : []);
          if (clientListed && !isDeepStrictEqual(pins(current), pins(ctx.lockfile))) clientOutbox.push({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
          logger.debug(`reloaded ${options.lockfilePath}`);
        } catch (error) {
          logger.warn(`kept the previous latch.lock: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    },
    log,
  };

  const handle = async (direction: Direction, frame: Frame | typeof END): Promise<void> => {
    if (frame === END) {
      await toServer.flushed();
      stopping = true;
      child.stdin.end();
      clearTimeout(escalation);
      escalation = setTimeout(() => {
        if (!running) return;
        logger.warn(`the server is still running ${exitGraceMs} ms after its input closed; sending SIGTERM`);
        signalServer("SIGTERM");
      }, exitGraceMs);
      return;
    }
    if (direction === "client->server" && frame.message !== null && "method" in frame.message && frame.message.method === "tools/list") clientListed = true;
    let decision: InterceptDecision;
    try {
      decision = await routeFrame(ctx, direction, frame);
    } catch (error) {
      logger.error(`internal error while routing a frame: ${error instanceof Error ? error.message : String(error)}`);
      decision = failClosed(ctx, direction, frame);
    }
    if (decision.action !== "forward") logger.debug(`${direction} ${describeFrame(frame)}: ${decision.action}`);
    const [onward, back] = direction === "client->server" ? [toServer, toClient] : [toClient, toServer];
    if (decision.action === "forward") onward.write(frame.raw);
    else if (decision.action === "rewrite") onward.write(serialize(decision.message));
    else if (decision.action === "respond") back.write(serialize(decision.message));
    sendOutbox();
  };
  const sendOutbox = () => {
    for (const message of outbox.splice(0)) toServer.write(serialize(message));
    for (const message of clientOutbox.splice(0)) toClient.write(serialize(message));
  };

  // Client frames held while the server's tools are unverified; null when nothing is held.
  let held: Array<Frame | typeof END> | null = null;
  let holdTimer: NodeJS.Timeout | undefined;
  const holdTimeoutMs = options.holdTimeoutMs ?? DEFAULT_HOLD_TIMEOUT_MS;

  const fromClient = async (frame: Frame | typeof END): Promise<void> => {
    if (held !== null && (frame === END || keepsOrderWithCalls(frame))) {
      held.push(frame);
    } else if (frame !== END && !ctx.verified && isToolsCall(frame)) {
      logger.debug(`holding ${describeFrame(frame)} until the server's tools are verified`);
      held = [frame];
      verifyTools(ctx, frame.message!);
      sendOutbox();
      holdTimer = setTimeout(() => enqueue(() => release(true)), holdTimeoutMs);
    } else {
      await handle("client->server", frame);
    }
  };

  /** Route held frames in order; a timeout routes them even if still unverified. */
  const release = async (timedOut: boolean): Promise<void> => {
    if (held === null || (!timedOut && !ctx.verified)) return;
    clearTimeout(holdTimer);
    const frames = held;
    held = null;
    if (timedOut) logger.warn(`tools still unverified after ${holdTimeoutMs} ms; releasing ${frames.length} held client frames`);
    for (const [i, frame] of frames.entries()) {
      if (timedOut) {
        await handle("client->server", frame);
        continue;
      }
      await fromClient(frame);
      // fromClient holds again if a call meets an unverified server; keep the rest behind it.
      const again = held as Array<Frame | typeof END> | null;
      if (again !== null) {
        again.push(...frames.slice(i + 1));
        return;
      }
    }
  };

  let queue = Promise.resolve();
  const enqueue = (task: () => Promise<void>) => {
    queue = queue.then(task).catch((error: unknown) => logger.error(`internal error: ${String(error)}`));
  };
  const maxLineBytes = options.maxLineBytes ?? MAX_LINE_BYTES;
  /** Route a frame in its turn. Until then it counts as waiting, so a flood stops its sender. */
  const arrive = (frame: Frame, bound: Backlog, route: () => Promise<void>) => {
    if (bound === serverBound) arrivedSinceRefresh = true;
    bound.add(frame.raw.length);
    enqueue(() => route().finally(() => bound.remove(frame.raw.length)));
  };
  /** A line too long to check was dropped. Its request cannot succeed any more, so say so now. */
  const onOversized = (who: "client" | "server") => (head: string, tail: string) =>
    enqueue(async () => {
      logger.warn(`dropped a line from the ${who} that was longer than ${maxLineBytes} bytes`);
      const id = idFromEdges(head, tail);
      if (id === undefined || (who === "server" && ctx.ownRequests.delete(id))) return;
      const message = `LatchVerify dropped this ${who === "client" ? "request" : "response"}: it is longer than ${maxLineBytes} bytes`;
      toClient.write(serialize({ jsonrpc: "2.0", id, error: { code: -32603, message } }));
    });
  const stopClient = readFrames(input, (frame) => arrive(frame, serverBound, () => fromClient(frame)), { maxLineBytes, onOversized: onOversized("client") });
  const stopServer = readFrames(
    child.stdout,
    (frame) =>
      arrive(frame, clientBound, async () => {
        await handle("server->client", frame);
        await release(false);
      }),
    { maxLineBytes, onOversized: onOversized("server") },
  );
  // Registered after readFrames, so it has delivered a final unterminated line by now.
  input.once("end", () => enqueue(() => fromClient(END)));

  // While something waits for a person, notice their decision even if the client is idle. In the
  // queue like a frame, so it never changes the state a frame is being judged by.
  const decisionTimer = setInterval(() => {
    if (!clientListed || !ctx.pending.some((change) => change.serverId === options.serverId)) return;
    enqueue(async () => {
      await ctx.refresh(true);
      sendOutbox();
    });
  }, DECISION_POLL_MS);
  decisionTimer.unref();

  const handlers = FORWARDED_SIGNALS.map((signal) => {
    const handler = () => {
      log(`received ${signal}; passing it on to the server`);
      signalServer(signal);
    };
    process.on(signal, handler);
    return [signal, handler] as const;
  });

  try {
    const delivered = exited.then(async () => {
      await queue;
      await toClient.flushed();
    });
    const gaveUp = await Promise.race([delivered.then(() => false), abandoned.then(() => true)]);
    const signal = child.signalCode;
    const code = child.exitCode ?? (signal !== null ? 128 + (constants.signals[signal] ?? 0) : 1);
    // The write nobody reads would keep this process alive.
    if (gaveUp && output === process.stdout) process.exit(code);
    return code;
  } finally {
    clearTimeout(holdTimer);
    clearInterval(decisionTimer);
    clearTimeout(escalation);
    process.off("exit", killWithProxy);
    stopClient();
    stopServer();
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
}

/**
 * Identity of a file's current content: inode, size and mtime ("missing" when absent). Atomic
 * writes rename a new file into place, so every write changes the inode.
 */
async function fileStamp(path: string): Promise<string> {
  try {
    const info = await stat(path);
    return `${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch (error) {
    if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
}

/** "tools/call #3", "response #3", "unparsed line": a frame named for logs, without its contents. */
function describeFrame(frame: Frame): string {
  const { message } = frame;
  if (message === null) return "unparsed line";
  const id = "id" in message ? ` #${JSON.stringify(message.id)}` : "";
  return `${typeof message.method === "string" ? message.method : "response"}${id}`;
}

/** Marks the end of the client's input in the client frame sequence. */
const END = Symbol("end of client input");

function isToolsCall(frame: Frame): boolean {
  return frame.message !== null && isRequest(frame.message) && frame.message.method === "tools/call";
}

/**
 * Client frames that must stay behind a held tools/call: later calls, and cancellations, which may
 * name a held call and would mean nothing to the server before it.
 */
function keepsOrderWithCalls(frame: Frame): boolean {
  return isToolsCall(frame) || (frame.message !== null && frame.message.method === "notifications/cancelled");
}

/**
 * The decision when routing itself failed. A tools/call from the client is answered with an
 * error rather than forwarded unchecked, and the server is marked unverified so later calls are
 * blocked until a tool list is analyzed again. Nothing from the server is passed on unchecked: an
 * answer becomes an error, anything else is dropped. The rest of what the client sends is forwarded.
 */
function failClosed(ctx: InterceptorContext, direction: Direction, frame: Frame): InterceptDecision {
  ctx.verified = false;
  const { message } = frame;
  if (direction === "client->server" && message !== null && isRequest(message) && message.method === "tools/call") {
    const name = (message.params as { name?: unknown } | null | undefined)?.name;
    return { action: "respond", message: buildBlockError(message.id, typeof name === "string" ? name : "(unnamed)", { kind: "internal_error" }) };
  }
  if (direction === "client->server") return { action: "forward" };
  if (message === null || !isResponse(message)) return { action: "drop" };
  return { action: "rewrite", message: { jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "LatchVerify could not check this response, so it was withheld" } } };
}

interface Backlog {
  add(bytes: number): void;
  remove(bytes: number): void;
  waiting(): number;
}

/** Counts bytes read from `source` that are not written yet, and stops reading it while there are too many. */
function backlog(source: Readable): Backlog {
  let bytes = 0;
  let paused = false;
  return {
    add(count) {
      bytes += count;
      if (paused || bytes <= MAX_WAITING_BYTES) return;
      paused = true;
      source.pause();
    },
    remove(count) {
      bytes -= count;
      if (!paused || bytes > MAX_WAITING_BYTES / 2) return;
      paused = false;
      source.resume();
    },
    waiting: () => bytes,
  };
}

/** Ordered, non-blocking line writes to one stream. The first failure is reported once. */
function lineWriter(stream: Writable, bound: Backlog, onError: (error: Error) => void) {
  let chain = Promise.resolve();
  let failed = false;
  let written = 0;
  const fail = (error: unknown) => {
    if (failed) return;
    failed = true;
    onError(error instanceof Error ? error : new Error(String(error)));
  };
  stream.on("error", fail);
  return {
    write(line: string): void {
      if (failed) return;
      bound.add(line.length);
      chain = chain
        .then(() => (failed ? undefined : writeLine(stream, line)))
        .catch(fail)
        .finally(() => {
          written++;
          bound.remove(line.length);
        });
    },
    /** Lines written so far, to tell a slow reader from one that stopped. */
    written: () => written,
    flushed: (): Promise<void> => chain,
  };
}

export * from "./transport.js";
export * from "./interceptor.js";
export * from "./blocker.js";
export * from "./analysis.js";
export * from "./capture.js";
