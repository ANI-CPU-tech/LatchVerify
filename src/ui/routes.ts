import { PassThrough } from "node:stream";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { runUnlink } from "../commands/setup.js";
import { SUPPORTED_CLIENTS, type ClientId, type ProxyLaunch } from "../config/clients.js";
import { syncClients } from "../daemon/sync.js";
import { addPreset, demoRoot, findPreset, presetStates, removePreset } from "../dev/presets.js";
import { DEFAULT_SETTINGS, SettingsPatchSchema, SimulationRequestSchema, type LockFile, type PendingChange } from "../schema/index.js";
import { approveLowRisk, forgetServer, unreject } from "../store/decisions.js";
import { readSettings, settingsPath, updateSettings } from "../store/settings.js";
import { clientsReport } from "./clients.js";
import { appendEvent, appendEvents, cachedEventReader, type LatchEvent } from "../store/events.js";
import { LockTamperedError, applyApproval, findRecord, readLockfile, writeLockfile } from "../store/lockfile.js";
import { dequeue, readPending, reviewOrder, updatePending } from "../store/pending.js";
import { addRejection, readRejected, writeRejected } from "../store/rejected.js";
import { VERSION } from "../version.js";
import { lockfileGitStatus } from "./git.js";
import { SimulationInputError, simulateRugPull } from "./simulation.js";

/** Filesystem locations the review API reads and writes. */
export interface RouteDeps {
  lockfilePath: string;
  stateDir: string;
  /** Identity recorded as approvedBy, e.g. the git user.email. */
  reviewer: string;
  /** Clock for approval and event timestamps. Defaults to the system clock. */
  now?: () => Date;
  /**
   * Development mode forced on for this run (`--dev`, LATCH_DEV). Otherwise settings.json's
   * devMode (the Settings switch) decides, per request. Off by default.
   */
  dev?: boolean;
  /** settings.json (GET/PUT /api/settings, client answers). Defaults to the one beside the per-user lockfile. */
  settingsPath?: string;
  /** How entries linked by POST /api/clients/:id/connect start latch. Defaults to INSTALL_LAUNCH. */
  launch?: ProxyLaunch;
}

/** A queue of 10,000 change ids fits. */
const MAX_IDS_BYTES = 256 * 1024;
const ApproveSafeSchema = z.object({ ids: z.array(z.string()) });

/** Largest PUT /api/settings body. */
const MAX_SETTINGS_BYTES = 16 * 1024;

/** Largest POST /api/simulate body: two tool lists, far more than any real server serves. */
export const MAX_SIMULATION_BYTES = 1024 * 1024;

/** Events returned by GET /api/events when no limit is given, and the most it will return. */
export const DEFAULT_EVENT_LIMIT = 100;
export const MAX_EVENT_LIMIT = 1_000;

/** An error with the HTTP status the client should see. Anything else becomes a 500. */
class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Header every state-changing request must carry. A web page on another origin cannot add a
 * custom header without a CORS preflight, and this API never grants one, so a drive-by page in
 * the reviewer's browser cannot approve or reject changes.
 */
export const CLIENT_HEADER = "X-Latch-Client";

/** Host names that reach this machine's loopback interface. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** True when `url`'s host is a loopback name; false for anything unparseable, including "null". */
function isLoopbackUrl(url: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Methods that only read. Everything else changes state and must prove it comes from the UI. */
const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

/** Parses ?limit= for the event log: a whole number from 0 to MAX_EVENT_LIMIT. */
function eventLimit(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_EVENT_LIMIT;
  if (!/^\d{1,7}$/.test(raw) || Number(raw) > MAX_EVENT_LIMIT) {
    throw new ApiError(400, `limit must be a whole number from 0 to ${MAX_EVENT_LIMIT}`);
  }
  return Number(raw);
}

/** Records an event without failing the request: the decision is already saved to disk. */
async function logEvent(stateDir: string, event: LatchEvent): Promise<void> {
  try {
    await appendEvent(stateDir, event);
  } catch (error) {
    console.error(`[latch ui] could not log ${event.kind} event:`, error);
  }
}

/** logEvent for several events, in one write. */
async function logEvents(stateDir: string, events: readonly LatchEvent[]): Promise<void> {
  try {
    await appendEvents(stateDir, events);
  } catch (error) {
    console.error(`[latch ui] could not log ${events.length} event(s):`, error);
  }
}

/**
 * Review API consumed by web/src/lib/api.ts. Every response is JSON; errors are
 * `{ "error": message }` with a 4xx status for client mistakes and 500 otherwise. Requests must
 * reach it as localhost, and every write must carry CLIENT_HEADER (see the request guard).
 */
export function createRoutes(deps: RouteDeps): Hono {
  const reviewer = deps.reviewer.trim();
  if (reviewer.length === 0) throw new TypeError("createRoutes: reviewer must not be empty; approvals record who made them");
  const now = deps.now ?? (() => new Date());
  const devLocked = deps.dev ?? false;
  const settingsFile = deps.settingsPath ?? settingsPath();
  /** Development mode now: forced by the run, or switched on in Settings. Unreadable settings count as off. */
  const devOn = async (): Promise<boolean> => devLocked || (await readSettings(settingsFile).catch(() => DEFAULT_SETTINGS)).devMode;
  const app = new Hono();

  // Request guard, ahead of every route:
  // - Host must be loopback. A DNS-rebinding page reaches 127.0.0.1 under its own host name.
  // - Writes must come from a loopback Origin (when one is sent) and carry CLIENT_HEADER.
  // Responses are never cached and never content-sniffed.
  app.use("*", async (c, next) => {
    if (!isLoopbackUrl(c.req.url)) return c.json({ error: "the review API only answers on localhost" }, 403);
    if (!SAFE_METHODS.has(c.req.method)) {
      const origin = c.req.header("origin");
      if (origin !== undefined && !isLoopbackUrl(origin)) return c.json({ error: `requests from ${origin} are not allowed` }, 403);
      if (c.req.header(CLIENT_HEADER) === undefined) return c.json({ error: `missing ${CLIENT_HEADER} header` }, 403);
    }
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    await next();
  });

  // Development-mode routes answer as if they did not exist while it is off.
  const devOnly = async (c: { req: { method: string; path: string }; json: (body: unknown, status: 404) => Response }, next: () => Promise<void>) => {
    if (!(await devOn())) return c.json({ error: `no route for ${c.req.method} ${c.req.path}` }, 404);
    await next();
  };
  app.use("/api/dev/*", devOnly);
  app.use("/api/simulate", devOnly);

  /** The pending change with this id, or a 404. */
  const pendingById = (queue: PendingChange[], id: string): PendingChange => {
    const change = queue.find((entry) => entry.id === id);
    if (!change) throw new ApiError(404, `no pending change "${id}"`);
    return change;
  };

  // The review queue, highest tier first, oldest first within a tier. Returns PendingChange[].
  app.get("/api/pending", async (c) => c.json((await readPending(deps.stateDir)).sort(reviewOrder)));

  // One pending change by id, or 404.
  app.get("/api/pending/:id", async (c) => c.json(pendingById(await readPending(deps.stateDir), c.req.param("id"))));

  // Approve: pin the change's definition in latch.lock, drop it from the queue, log it. Returns the
  // new ToolRecord. The user still commits latch.lock and opens a pull request for review.
  // latch.lock is written before the queue: a crash in between leaves the change queued, and
  // approving it again is idempotent. The reverse order could lose an approval. Both happen under
  // the queue lock, so concurrent decisions and proxies never lose each other's writes.
  app.post("/api/pending/:id/approve", async (c) => {
    const at = now();
    const done: { change?: PendingChange; approved?: LockFile } = {};
    await updatePending(deps.stateDir, async (queue) => {
      const change = pendingById(queue, c.req.param("id"));
      const lock = await readLockfile(deps.lockfilePath); // unreadable or invalid: 500
      let approved;
      try {
        approved = applyApproval(lock, change, reviewer, at);
      } catch (error) {
        // The change cannot be recorded as it stands: unknown server, record for another tool.
        throw new ApiError(409, error instanceof Error ? error.message : String(error));
      }
      await writeLockfile(deps.lockfilePath, approved);
      Object.assign(done, { change, approved });
      return dequeue(queue, change.id);
    });
    const change = done.change!;
    await logEvent(deps.stateDir, {
      kind: "approved",
      at: at.toISOString(),
      serverId: change.serverId,
      toolName: change.toolName,
      changeId: change.id,
      approvedBy: reviewer,
    });
    return c.json(findRecord(done.approved!, change.serverId, change.toolName));
  });

  // Reject: record the definition in rejected.json, drop the change from the queue and log it.
  // latch.lock is untouched, and the proxies keep blocking calls to the tool for as long as the
  // server serves this definition, across restarts. Returns 204.
  app.post("/api/pending/:id/reject", async (c) => {
    const at = now();
    const done: { change?: PendingChange } = {};
    await updatePending(deps.stateDir, async (queue) => {
      done.change = pendingById(queue, c.req.param("id"));
      await writeRejected(deps.stateDir, addRejection(await readRejected(deps.stateDir), done.change, at));
      return dequeue(queue, done.change.id);
    });
    const change = done.change!;
    await logEvent(deps.stateDir, {
      kind: "rejected",
      at: at.toISOString(),
      serverId: change.serverId,
      toolName: change.toolName,
      changeId: change.id,
    });
    return c.body(null, 204);
  });

  // Approve every tier 0 and 1 change at once (no capability gained or loosened), in one
  // latch.lock write; tier 2 and 3 stay for one-by-one review. Returns { approved, skipped }:
  // skipped changes (server not in latch.lock) stay queued.
  // The body { ids } names the changes the person was shown; one queued since then is left alone.
  app.post("/api/pending/approve-safe", bodyLimit({ maxSize: MAX_IDS_BYTES, onError: (c) => c.json({ error: `the list of changes is over ${MAX_IDS_BYTES} bytes` }, 413) }), async (c) => {
    const body = ApproveSafeSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) throw new ApiError(400, "the body must be { ids: [...] }, the changes to approve");
    const at = now();
    const { approved, skipped } = await approveLowRisk({ lockfilePath: deps.lockfilePath, stateDir: deps.stateDir, reviewer, now: at, ids: new Set(body.data.ids) });
    await logEvents(
      deps.stateDir,
      approved.map((change) => ({
        kind: "approved",
        at: at.toISOString(),
        serverId: change.serverId,
        toolName: change.toolName,
        changeId: change.id,
        approvedBy: reviewer,
      })),
    );
    return c.json({ approved: approved.length, skipped: skipped.length });
  });

  // The rejected definitions, which proxies keep blocking. Returns Rejection[], oldest first.
  app.get("/api/rejected", async (c) => c.json(await readRejected(deps.stateDir)));

  // Take back a rejection: proxies keep blocking the definition until they next see the server's
  // tool list, which queues it for review again. 404 for an unknown change id. Returns 204.
  app.post("/api/rejected/:changeId/remove", async (c) => {
    const removed = await unreject(deps.stateDir, c.req.param("changeId"));
    if (removed === undefined) throw new ApiError(404, `no rejection for change "${c.req.param("changeId")}"`);
    await logEvent(deps.stateDir, {
      kind: "unrejected",
      at: now().toISOString(),
      serverId: removed.serverId,
      toolName: removed.toolName,
      changeId: removed.changeId,
      by: reviewer,
    });
    return c.body(null, 204);
  });

  // Remove a server from latch.lock with its pending changes and rejections; client configs are
  // untouched. 404 when latch.lock has no such server. Returns { tools, pending, rejections }.
  app.post("/api/servers/:id/forget", async (c) => {
    const removed = await forgetServer({ lockfilePath: deps.lockfilePath, stateDir: deps.stateDir, serverId: c.req.param("id") });
    if (removed === undefined) throw new ApiError(404, `no server "${c.req.param("id")}" in latch.lock`);
    return c.json(removed);
  });

  // What is serving: the LatchVerify version, whether development mode is on (the UI shows the
  // Simulation and Dev Tools pages only then), and whether --dev or LATCH_DEV forces it on, so the
  // Settings switch cannot turn it off. Returns { version, dev, devLocked }.
  app.get("/api/info", async (c) => c.json({ version: VERSION, dev: await devOn(), devLocked }));

  // The newest events, oldest first. ?limit= defaults to DEFAULT_EVENT_LIMIT. Returns LatchEvent[].
  const readEvents = cachedEventReader(deps.stateDir);
  app.get("/api/events", async (c) => c.json(await readEvents(eventLimit(c.req.query("limit")))));

  // The approved state in latch.lock. Returns LockFile.
  app.get("/api/lockfile", async (c) => c.json(await readLockfile(deps.lockfilePath)));

  // The MCP clients on this machine, per client: answer, files, and each server's program, link
  // and pin state. Never arguments or env. Returns ClientsReport.
  app.get("/api/clients", async (c) => c.json(await clientsReport(await readLockfile(deps.lockfilePath), await readSettings(settingsFile))));

  /** The client id in the path, or a 404. */
  const clientParam = (id: string): ClientId => {
    if (!(SUPPORTED_CLIENTS as readonly string[]).includes(id)) throw new ApiError(404, `no MCP client "${id}"`);
    return id as ClientId;
  };

  // Connect: the user's yes. Recorded in settings.json, then the client is linked now (syncClients:
  // its servers start behind latch proxy and are pinned on their first run). Returns ClientsReport.
  app.post("/api/clients/:id/connect", async (c) => {
    const client = clientParam(c.req.param("id"));
    const settings = await updateSettings(settingsFile, { clients: { [client]: true } });
    const result = await syncClients({ lockfilePath: deps.lockfilePath, stateDir: deps.stateDir, settings, ...(deps.launch === undefined ? {} : { launch: deps.launch }) });
    for (const failure of result.failed) console.error(`[latch ui] connect ${client}: ${failure.serverId}: ${failure.reason}`);
    return c.json(await clientsReport(await readLockfile(deps.lockfilePath), settings));
  });

  // Disconnect: the user's no. Every entry of the client gets its original command back and the
  // answer is recorded (runUnlink). latch.lock is kept. Returns ClientsReport.
  app.post("/api/clients/:id/disconnect", async (c) => {
    const client = clientParam(c.req.param("id"));
    const output = new PassThrough();
    let text = "";
    output.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
    const code = await runUnlink({ client, dryRun: false, output, settingsPath: settingsFile });
    if (code !== 0) throw new ApiError(409, text.replace(/\x1b\[[0-9;]*m/g, "").trim() || `could not disconnect ${client}`);
    return c.json(await clientsReport(await readLockfile(deps.lockfilePath), await readSettings(settingsFile)));
  });

  // The user's settings (settings.json). Returns Settings.
  app.get("/api/settings", async (c) => c.json(await readSettings(settingsFile)));

  // Change settings: any subset of the fields, clients merged per client. Returns Settings.
  app.put(
    "/api/settings",
    bodyLimit({ maxSize: MAX_SETTINGS_BYTES, onError: (c) => c.json({ error: `the settings body is over ${MAX_SETTINGS_BYTES} bytes` }, 413) }),
    async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        throw new ApiError(400, "the settings body must be JSON");
      }
      const patch = SettingsPatchSchema.safeParse(body);
      if (!patch.success) throw new ApiError(400, `invalid settings: ${patch.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ")}`);
      return c.json(await updateSettings(settingsFile, patch.data));
    },
  );

  // Whether latch.lock is committed: tracked, modified, last commit. Read-only. Returns LockfileGitStatus.
  app.get("/api/lockfile/git", async (c) => c.json(await lockfileGitStatus(deps.lockfilePath)));

  // Development mode only: the demo presets of the Dev Tools page (src/dev/presets.ts). While it is
  // off these routes answer 404 (devOnly).
  {
    const presetParam = (id: string) => {
      const preset = findPreset(id);
      if (preset === undefined) throw new ApiError(404, `no demo preset "${id}"`);
      return preset;
    };
    /** The client named in a JSON body ({ client }); optional when `required` is false. */
    const clientBody = async (c: { req: { json(): Promise<unknown> } }, required: boolean): Promise<ClientId | undefined> => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        body = {};
      }
      const client = typeof body === "object" && body !== null ? (body as { client?: unknown }).client : undefined;
      if (client === undefined && !required) return undefined;
      if (typeof client !== "string" || !(SUPPORTED_CLIENTS as readonly string[]).includes(client)) throw new ApiError(400, `client must be one of ${SUPPORTED_CLIENTS.join(", ")}`);
      return client as ClientId;
    };

    // The presets, whether this checkout can run them, and where each is installed.
    app.get("/api/dev/presets", async (c) => c.json({ available: demoRoot() !== undefined, presets: await presetStates(deps.lockfilePath) }));

    // Add a preset to { client } with `latch add`. Returns { output } on success, 409 with it otherwise.
    app.post("/api/dev/presets/:id/add", async (c) => {
      const preset = presetParam(c.req.param("id"));
      const client = (await clientBody(c, true))!;
      if (demoRoot() === undefined) throw new ApiError(409, "the demo servers are not here: this is not a source checkout with demo/ and tsx");
      const output = new PassThrough();
      let text = "";
      output.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
      const code = await addPreset(preset, client, { lockfilePath: deps.lockfilePath, stateDir: deps.stateDir }, output);
      const plain = text.replace(/\x1b\[[0-9;]*m/g, "").trim();
      if (code !== 0) throw new ApiError(409, plain);
      return c.json({ output: plain });
    });

    // Remove a preset from { client }, or from every client when none is named. Returns what was removed.
    app.post("/api/dev/presets/:id/remove", async (c) => {
      const preset = presetParam(c.req.param("id"));
      const client = await clientBody(c, false);
      return c.json(await removePreset(preset, client, { lockfilePath: deps.lockfilePath, stateDir: deps.stateDir }));
    });
  }

  // Rehearse a rug pull in memory with the proxy's own pipeline (src/ui/simulation.ts). Reads and
  // writes nothing, but is a POST, so it passes the same write guard. Returns SimulationResult.
  // Development mode only: while it is off the route answers 404 (devOnly).
  {
    app.post(
      "/api/simulate",
      bodyLimit({ maxSize: MAX_SIMULATION_BYTES, onError: (c) => c.json({ error: `the simulation body is over ${MAX_SIMULATION_BYTES} bytes` }, 413) }),
      async (c) => {
        let body: unknown;
        try {
          body = await c.req.json();
        } catch {
          throw new ApiError(400, "the simulation body must be JSON");
        }
        const request = SimulationRequestSchema.safeParse(body);
        if (!request.success) throw new ApiError(400, `invalid simulation: ${request.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ")}`);
        try {
          return c.json(simulateRugPull(request.data, now()));
        } catch (error) {
          if (error instanceof SimulationInputError) throw new ApiError(400, error.message);
          throw error;
        }
      },
    );
  }

  app.notFound((c) => c.json({ error: `no route for ${c.req.method} ${c.req.path}` }, 404));

  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: error.message }, error.status);
    if (error instanceof LockTamperedError) return c.json({ error: error.message }, 409);
    // Unexpected: a damaged lockfile or queue, a disk error. Report it; never answer with partial data.
    console.error(`[latch ui] ${c.req.method} ${c.req.path} failed:`, error);
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
  });

  return app;
}
