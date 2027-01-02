import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { hashTool, sha256Hex } from "../analyze/hash.js";
import { McpToolSchema, type McpTool, type ToolRecord } from "../schema/index.js";
import { integrityDir } from "./integrity.js";
import { writeFileAtomic } from "./replace.js";

/** A server whose definitions are larger than this keeps none: reading them back would slow every start. */
const MAX_FILE_CHARS = 32 * 1024 * 1024;

const FileSchema = z.object({ version: z.literal(1), tools: z.array(McpToolSchema) });

/**
 * The approved definitions of one server's tools, as text. latch.lock holds only their hashes, so
 * the proxy keeps the text the first time it sees a definition that matches its pin, and shows the
 * client that text when the server later rewords it. Lives beside the integrity records, per user
 * and per lockfile, outside the repository.
 *
 * The file needs no signature: a definition is used only when it hashes to the pinned record
 * (`get`), so an edited one is as good as missing.
 */
export class ApprovedDefinitions {
  readonly #path: string;
  #tools: Promise<Map<string, McpTool>> | undefined;

  constructor(lockfilePath: string, serverId: string, dir: string = integrityDir()) {
    this.#path = join(dir, "approved", `${sha256Hex(JSON.stringify([resolve(lockfilePath), serverId]))}.json`);
  }

  /** The definition `record` pins, or undefined when this machine has not seen it. */
  async get(record: ToolRecord): Promise<McpTool | undefined> {
    const tool = (await this.#load()).get(record.name);
    return tool !== undefined && matches(tool, record) ? tool : undefined;
  }

  /**
   * Keep `tools`, each of which matches its record in `records`. Definitions of tools no longer
   * pinned are dropped. Writes only when something changed.
   */
  async remember(tools: readonly McpTool[], records: readonly ToolRecord[]): Promise<void> {
    const known = await this.#load();
    const pinned = new Map(records.map((record) => [record.name, record]));
    let changed = false;
    for (const tool of tools) {
      const record = pinned.get(tool.name);
      const current = known.get(tool.name);
      if (record === undefined || !matches(tool, record) || (current !== undefined && matches(current, record))) continue;
      known.set(tool.name, tool);
      changed = true;
    }
    if (!changed) return;
    for (const name of known.keys()) if (!pinned.has(name)) known.delete(name);
    const text = JSON.stringify({ version: 1, tools: [...known.values()] });
    if (text.length > MAX_FILE_CHARS) return;
    await mkdir(dirname(this.#path), { recursive: true });
    await writeFileAtomic(this.#path, text);
  }

  /** A missing or damaged file holds nothing: it is filled again from the next matching list. */
  #load(): Promise<Map<string, McpTool>> {
    return (this.#tools ??= readFile(this.#path, "utf8")
      .then((text) => new Map(FileSchema.parse(JSON.parse(text)).tools.map((tool) => [tool.name, tool])))
      .catch(() => new Map<string, McpTool>()));
  }
}

function matches(tool: McpTool, record: ToolRecord): boolean {
  try {
    return hashTool(tool).composite === record.hashes.composite;
  } catch {
    return false;
  }
}
