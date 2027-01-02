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

interface Entry {
  tool: McpTool;
  composite: string;
}

/**
 * The definitions of one server's tools, as text: those latch.lock pins and the latest one queued for
 * each tool, which a person may approve at any time. latch.lock holds only hashes, so the proxy
 * keeps the text itself, to show the client what was approved when the server later rewords it.
 * Lives beside the integrity records, per user and per lockfile, outside the repository.
 *
 * The file needs no signature: a definition is used only when it hashes to the pinned record
 * (`get`), so an edited one is as good as missing.
 */
export class ApprovedDefinitions {
  readonly #path: string;
  #entries: Promise<Entry[]> | undefined;

  constructor(lockfilePath: string, serverId: string, dir: string = integrityDir()) {
    this.#path = join(dir, "approved", `${sha256Hex(JSON.stringify([resolve(lockfilePath), serverId]))}.json`);
  }

  /** The definition `record` pins, or undefined when this machine has not seen it. */
  async get(record: ToolRecord): Promise<McpTool | undefined> {
    const find = async () => (await this.#load()).find((entry) => entry.composite === record.hashes.composite && entry.tool.name === record.name)?.tool;
    const found = await find();
    if (found !== undefined) return found;
    // Another proxy of the same server may have kept it since.
    this.#entries = undefined;
    return find();
  }

  /**
   * Keep the definitions `tools`, seen now, for the pins `records` of this server. Older ones that no
   * record pins are dropped. Writes only when something is new.
   */
  async remember(tools: readonly McpTool[], records: readonly ToolRecord[]): Promise<void> {
    const seen = tools.flatMap((tool): Entry[] => {
      const composite = hashOf(tool);
      return composite === undefined ? [] : [{ tool, composite }];
    });
    const has = (entries: readonly Entry[]) => {
      const keys = new Set(entries.map(keyOf));
      return seen.every((entry) => keys.has(keyOf(entry)));
    };
    if (has(await this.#load())) return;
    // Merge into the file as it is now: another proxy of the same server writes it too.
    this.#entries = undefined;
    const pinned = new Set(records.map((record) => keyOf({ tool: record, composite: record.hashes.composite })));
    const fresh = new Set(seen.map(keyOf));
    const names = new Set(seen.map(({ tool }) => tool.name));
    const kept = (await this.#load()).filter((entry) => !fresh.has(keyOf(entry)) && (pinned.has(keyOf(entry)) || !names.has(entry.tool.name)));
    const next = [...kept, ...seen];
    this.#entries = Promise.resolve(next);
    const text = JSON.stringify({ version: 1, tools: next.map(({ tool }) => tool) });
    if (text.length > MAX_FILE_CHARS) return;
    await mkdir(dirname(this.#path), { recursive: true });
    await writeFileAtomic(this.#path, text);
  }

  /** A missing or damaged file holds nothing: it is filled again from the next list. */
  #load(): Promise<Entry[]> {
    return (this.#entries ??= readFile(this.#path, "utf8")
      .then((text) =>
        FileSchema.parse(JSON.parse(text)).tools.flatMap((tool): Entry[] => {
          const composite = hashOf(tool);
          return composite === undefined ? [] : [{ tool, composite }];
        }),
      )
      .catch(() => []));
  }
}

const keyOf = ({ tool, composite }: { tool: { name: string }; composite: string }): string => `${composite} ${tool.name}`;

function hashOf(tool: McpTool): string | undefined {
  try {
    return hashTool(tool).composite;
  } catch {
    return undefined;
  }
}
