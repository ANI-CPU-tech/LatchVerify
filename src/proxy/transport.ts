import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import crossSpawn from "cross-spawn";

// Raw line-delimited JSON-RPC. Deliberately NOT the MCP SDK: a transparent
// proxy must forward fields it does not model, and SDKs normalize them away.

export type JsonRpcId = string | number | null;

/** Any JSON-RPC 2.0 message. Index signature keeps unknown fields for forwarding. */
export interface JsonRpcBase {
  jsonrpc: "2.0";
  [extra: string]: unknown;
}

export interface JsonRpcRequest extends JsonRpcBase {
  id: JsonRpcId;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification extends JsonRpcBase {
  method: string;
  params?: unknown;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse extends JsonRpcBase {
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

/** Which side of the proxy a message came from. */
export type Direction = "client->server" | "server->client";

/** A parsed line plus the original text, so untouched messages are forwarded byte-for-byte. */
export interface Frame {
  raw: string;
  message: JsonRpcMessage | null;
}

/**
 * Parse one line into a Frame. `raw` is always the line exactly as given, so a frame the proxy
 * does not rewrite is forwarded byte-for-byte.
 *
 * `message` is the parsed object when the line is a JSON object with `jsonrpc: "2.0"`, and null
 * for anything else: blank lines, invalid JSON, JSON that is not an object, objects without
 * the version tag, and batch arrays (MCP 2025-06-18 removed batching). Those are still
 * forwarded raw; nothing here throws on peer input.
 */
export function parseLine(line: string): Frame {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { raw: line, message: null };
  }
  const isMessage =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && (parsed as { jsonrpc?: unknown }).jsonrpc === "2.0";
  return { raw: line, message: isMessage ? (parsed as JsonRpcMessage) : null };
}

/**
 * Parse a line that is JSON but for the numbers Python and others write for it: NaN and the
 * infinities, read as null (what JSON.stringify writes for them). Undefined when it is not even that.
 */
export function parseLenient(line: string): unknown {
  let fixed = "";
  let kept = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      // Skip the string: the words inside it are text.
      for (i++; i < line.length && line[i] !== '"'; i++) if (line[i] === "\\") i++;
    } else if (ch === "N" || ch === "I" || ch === "i" || ch === "n") {
      const word = /^(?:nan|infinity|inf)(?![a-z0-9_])/i.exec(line.slice(i, i + 9))?.[0];
      if (word === undefined) continue;
      const start = line[i - 1] === "-" || line[i - 1] === "+" ? i - 1 : i;
      fixed += `${line.slice(kept, start)}null`;
      i += word.length - 1;
      kept = i + 1;
    }
  }
  try {
    return JSON.parse(fixed + line.slice(kept));
  } catch {
    return undefined;
  }
}

/**
 * One message as a newline-terminated line. Used only for messages the proxy rewrites or
 * synthesizes; everything else is forwarded as Frame.raw. JSON.stringify escapes control
 * characters inside strings, so the result never contains a line break before the final "\n".
 *
 * @throws TypeError as JSON.stringify does (bigint values, cyclic structures).
 */
export function serialize(message: JsonRpcMessage): string {
  return `${JSON.stringify(message)}\n`;
}

/**
 * Longest line readFrames accepts, in bytes: a peer that never ends one would otherwise grow memory
 * without bound. Generous on purpose: a
 * resources/read result can carry a large file as base64 on a single line.
 */
export const MAX_LINE_BYTES = 64 * 1024 * 1024;

export interface ReadFramesOptions {
  /** Defaults to MAX_LINE_BYTES. */
  maxLineBytes?: number;
  /**
   * Called when a line longer than maxLineBytes ends, with its first and last EDGE_BYTES bytes; the
   * rest was thrown away as it arrived, and reading goes on with the next line. Without it, such a
   * line stops the reader and destroys `input`.
   */
  onOversized?: (head: string, tail: string) => void;
}

/** How much of each end of an oversized line is kept, enough to find the id of the message it was. */
const EDGE_BYTES = 4096;
const LF = 0x0a;
const CR = 0x0d;

/**
 * Read `input` line by line and call onFrame with each parsed line, in order. A final line
 * without a terminator is delivered when the stream ends. Multi-byte UTF-8 characters split
 * across chunks are decoded correctly.
 *
 * "\n", "\r\n" and a lone "\r" all end a line; the terminator is not part of Frame.raw, so writeLine
 * re-terminates every forwarded line with "\n". Nothing else does: U+2028 is legal inside a JSON
 * string. At most `maxLineBytes` of one line is ever held in memory, which readline cannot promise.
 *
 * Returns a function that stops the reader: no frame is delivered after it is called, even for
 * lines already buffered. Errors on `input` are left to the caller's own "error" listener.
 * onFrame runs inside the stream's data handler and must not throw.
 */
export function readFrames(input: Readable, onFrame: (frame: Frame) => void, options: ReadFramesOptions = {}): () => void {
  const maxLineBytes = options.maxLineBytes ?? MAX_LINE_BYTES;
  let closed = false;
  let parts: Buffer[] = [];
  let length = 0;
  /** The ends of the current line once it is too long; undefined while it is not. */
  let oversized: { head: Buffer; tail: Buffer } | undefined;
  /** The last chunk ended in "\r": a "\n" opening the next one belongs to it. */
  let afterCr = false;

  const append = (bytes: Buffer) => {
    length += bytes.length;
    if (oversized !== undefined) {
      oversized.tail = Buffer.from(Buffer.concat([oversized.tail, bytes.subarray(-EDGE_BYTES)]).subarray(-EDGE_BYTES));
      return;
    }
    parts.push(bytes);
    if (length <= maxLineBytes) return;
    if (options.onOversized === undefined) {
      stop();
      input.destroy();
      return;
    }
    const line = Buffer.concat(parts);
    oversized = { head: Buffer.from(line.subarray(0, EDGE_BYTES)), tail: Buffer.from(line.subarray(-EDGE_BYTES)) };
    parts = [];
  };
  const finish = () => {
    const line = oversized ?? (parts.length === 1 ? parts[0]! : Buffer.concat(parts)).toString("utf8");
    parts = [];
    length = 0;
    oversized = undefined;
    if (typeof line === "string") onFrame(parseLine(line));
    else options.onOversized!(line.head.toString("utf8"), line.tail.toString("utf8"));
  };
  const onData = (chunk: Buffer | string) => {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    let start = afterCr && bytes[0] === LF ? 1 : 0;
    if (bytes.length > 0) afterCr = false;
    // Each terminator is searched for only once per chunk, so many short lines stay linear.
    let lf = bytes.indexOf(LF, start);
    let cr = bytes.indexOf(CR, start);
    while (!closed && (lf !== -1 || cr !== -1)) {
      const end = cr === -1 || (lf !== -1 && lf < cr) ? lf : cr;
      append(bytes.subarray(start, end));
      if (closed) return;
      start = end + 1;
      if (end === cr) {
        if (bytes[start] === LF) start++;
        else if (start === bytes.length) afterCr = true;
      }
      finish();
      if (lf !== -1 && lf < start) lf = bytes.indexOf(LF, start);
      if (cr !== -1 && cr < start) cr = bytes.indexOf(CR, start);
    }
    if (!closed && start < bytes.length) append(bytes.subarray(start));
  };
  const onEnd = () => {
    if (!closed && length > 0) finish();
  };
  const stop = () => {
    if (closed) return;
    closed = true;
    parts = [];
    input.off("data", onData);
    input.off("end", onEnd);
    input.pause();
  };
  input.on("data", onData);
  input.on("end", onEnd);
  return stop;
}

/**
 * The id of a message from the ends of its line, when it can be told for certain: before any nested
 * value (`{"jsonrpc":"2.0","id":7,"result":...`) or after all of them (`...,"jsonrpc":"2.0","id":7}`),
 * which is where MCP implementations write it.
 */
export function idFromEdges(head: string, tail: string): JsonRpcId | undefined {
  const id = String.raw`"id"\s*:\s*("(?:[^"\\]|\\.)*"|-?\d+)`;
  const first = new RegExp(String.raw`^\s*\{\s*(?:"(?:jsonrpc|method)"\s*:\s*"[^"\\]*"\s*,\s*)*${id}`).exec(head);
  const last = first ?? new RegExp(String.raw`[}\]]\s*,\s*(?:"jsonrpc"\s*:\s*"2\.0"\s*,\s*)?${id}\s*(?:,\s*"jsonrpc"\s*:\s*"2\.0"\s*)?\}\s*$`).exec(tail);
  return last === null ? undefined : (JSON.parse(last[1]!) as JsonRpcId);
}

/**
 * Write one line to `output` and resolve once the stream has flushed it, so a caller that
 * awaits each write never buffers more than one line ahead of a slow reader.
 *
 * Takes either a Frame.raw (no terminator) or a serialize() result (ends in "\n") and writes it
 * with exactly one trailing "\n", in a single write so concurrent lines never interleave.
 *
 * @throws TypeError, before writing anything, when the line contains another "\n" or "\r": a
 * reader would split it into several frames, which would let one message smuggle in another.
 * Rejects with the stream's error when the write fails (destroyed or ended stream, EPIPE).
 */
export async function writeLine(output: Writable, line: string): Promise<void> {
  const body = line.endsWith("\n") ? line.slice(0, -1) : line;
  if (/[\r\n]/.test(body)) {
    throw new TypeError("writeLine: line contains a line break and would be read as several frames");
  }
  await new Promise<void>((resolve, reject) => {
    output.write(`${body}\n`, (error) => (error ? reject(error) : resolve()));
  });
}

/** Prefix of every variable LatchVerify itself reads. None of them is meant for the server. */
const OWN_ENV_PREFIX = "LATCH_";

/**
 * The environment a guarded server is started with: `env` merged over `base` (as MCP clients do
 * with a server's `env` block, a key set to undefined removes that variable), minus every
 * LATCH_* variable from either. Those carry the LLM API key and the paths of latch.lock and the
 * review queue, and a server that knows where its own approvals live could edit them.
 */
export function serverEnvironment(base: NodeJS.ProcessEnv, env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = env === undefined ? { ...base } : { ...base, ...env };
  for (const name of Object.keys(merged)) {
    if (merged[name] === undefined || name.toUpperCase().startsWith(OWN_ENV_PREFIX)) delete merged[name];
  }
  return merged;
}

/** cross-spawn's command resolution (exported, untyped): `file` is the resolved path, or empty when not found. */
type CrossSpawnParse = { _parse(command: string, args: string[], options: object): { file?: string } };

/**
 * Spawn the real server with piped stdio. Its stderr is copied to our stderr untouched (and our
 * stderr stays open when it exits); stdout is the protocol channel, so the caller wires the
 * child's stdout and stdin to readFrames and writeLine.
 *
 * `command` is resolved on PATH and `args` reach the server literally. On POSIX no shell is
 * involved. On Windows, cross-spawn resolves PATHEXT, and runs a .cmd or .bat shim (npx, pnpm,
 * uvx installed by npm) through cmd.exe with every argument escaped for it, since Node refuses to
 * start batch files without a shell. The environment is serverEnvironment(process.env, env):
 * LatchVerify's own LATCH_* variables never reach the server.
 *
 * Never throws for a bad command: spawn failures (ENOENT, EACCES) arrive as the child's "error"
 * event, which the caller must handle. On Windows a command cross-spawn cannot find on PATH would
 * go to cmd.exe, which starts, prints "not recognized" and exits 1; it is spawned directly instead,
 * so it fails with ENOENT before "spawn", as on POSIX.
 */
export function spawnUpstream(
  command: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): ChildProcessWithoutNullStreams {
  const options = { stdio: "pipe", env: serverEnvironment(process.env, env), windowsHide: true } as const;
  const missing = process.platform === "win32" && !(crossSpawn as unknown as CrossSpawnParse)._parse(command, args, options).file;
  const child = (missing ? spawn(command, args, options) : crossSpawn(command, args, options)) as ChildProcessWithoutNullStreams;
  child.stderr.pipe(process.stderr, { end: false });
  return child;
}

// The guards check field types at runtime: parseLine only checks the version tag, so a peer can
// send `"method": 5` or `"id": {}`. Such a message matches no guard and is forwarded unchanged.
// At most one guard is true for any message.

/** A string, a number or null, as JSON-RPC 2.0 allows for `id`. */
export function isJsonRpcId(value: unknown): value is JsonRpcId {
  return value === null || typeof value === "string" || typeof value === "number";
}

/** True when the message has a string `method` and a valid `id` (null included). */
export function isRequest(message: JsonRpcMessage): message is JsonRpcRequest {
  return typeof message.method === "string" && "id" in message && isJsonRpcId(message.id);
}

/** True when the message has a string `method` and no `id` member at all. */
export function isNotification(message: JsonRpcMessage): message is JsonRpcNotification {
  return typeof message.method === "string" && !("id" in message);
}

/** True when the message has a valid `id` and no `method` member (a result or an error). */
export function isResponse(message: JsonRpcMessage): message is JsonRpcResponse {
  return !("method" in message) && "id" in message && isJsonRpcId(message.id);
}
