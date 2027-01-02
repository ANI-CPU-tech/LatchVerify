# Architecture

LatchVerify is a **transparent stdio proxy**. The MCP client thinks it is talking to
the real server. The real server thinks it is talking to the client. LatchVerify reads
every message in between and steps in at three points.

## Process model

```
┌────────────┐  stdin/stdout   ┌──────────────────┐  stdin/stdout   ┌──────────────┐
│ MCP client │ ◄─────────────► │   latch proxy    │ ◄─────────────► │  real server │
│ (Claude,   │  JSON-RPC lines │  (this package)  │  JSON-RPC lines │ (child proc) │
│  Cursor…)  │                 └────────┬─────────┘                 └──────────────┘
└────────────┘                          │ reads / writes
                              ┌─────────┴──────────┐
                              │ latch.lock  (git)  │
                              │ .latch/pending.json│
                              │ .latch/events.jsonl│
                              └────────────────────┘
```

`latch init`, `latch setup` (or `latch add`, for one server) and the background sync rewrite each
server entry of a client the user connected. This:

```json
{ "command": "node", "args": ["weather.js"], "env": { "API_KEY": "..." } }
```

becomes this:

```json
{ "command": "/usr/bin/node", "args": ["--max-semi-space-size=1", "/path/to/latchverify/dist/cli.js", "--lockfile", "/home/me/.config/latchverify/latch.lock", "--state-dir", "/home/me/.config/latchverify/.latch", "proxy", "--server", "weather", "--", "node", "weather.js"], "env": { "API_KEY": "..." } }
```

Only `command` and `args` change, edited in place in the file; the entry's `env` is never read
into LatchVerify's data or written. Unlinking needs nothing but the args after `--`, so no copy of
the config is kept.

The entry names node and `dist/cli.js` by absolute path: clients start servers without
the user's shell setup, so a `latch` on the user's PATH (or a shell function) may not be
visible to them. An entry of the form `latch proxy ...` is still recognized as wrapped.

The client launches `latch proxy`. The proxy launches the original command as a
child process with `child_process.spawn` and piped stdio. The child's stderr passes
straight through. The proxy's own logs go to stderr and `.latch/events.jsonl`,
never stdout, because stdout is the protocol.

## The three interception points

| Message | Direction | What LatchVerify does |
|---|---|---|
| `tools/list` response | server → client | Capture every tool, extract capabilities, diff against `latch.lock`, queue changes. The list is still forwarded, but only with text a person approved: a tier-3 or unapproved tool is its name and a notice, a tier-2 change shows the approved definition, and a reworded tool keeps its approved text in the structure served now. |
| `tools/call` request | client → server | Block when the tool is unpinned or has a pending tier-2+ change. Otherwise forward. |
| `notifications/tools/list_changed` | server → client | The rug-pull signal. Re-fetch `tools/list` from the server and analyze it before the client acts on the change. Then forward the notification. |

Everything else (`initialize`, `resources/*`, `prompts/*`, pings, unknown methods) is
forwarded byte-for-byte. The proxy only records the negotiated protocol version from
the `initialize` response, which it stores in `ToolRecord.specVersion`.

To tell a `tools/list` response apart from other responses, the proxy keeps an
`inflight` map from client request id to method (`InterceptorContext.inflight`).

### Why enforce at `tools/call` and not `tools/list`

Removing a tool from `tools/list` makes the model believe the tool never existed,
so it may improvise, retry, or give confusing answers. Leaving the tool listed and
failing the call with a clear error makes the model tell the user what happened.

### Blocking

A blocked call never reaches the server. The proxy answers the client directly:

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "error": {
    "code": -32001,
    "message": "LatchVerify blocked \"get_forecast\" pending review — run `latch review`",
    "data": { "reason": { "kind": "hard_block", "changeId": "chg_7f3a91" } }
  }
}
```

The error message is written for the model to read and relay. An error response,
rather than a dropped request, keeps the agent from hanging until a timeout.

## Pipeline

Each tool in a `tools/list` response goes through the same five stages:

```
capture ──► extract ──► diff ──► tier ──► enforce
```

1. **Capture** (`proxy/interceptor.ts`). Validate the result with
   `McpToolListSchema`. The schema is loose so unknown fields survive.
2. **Extract** (`analyze/hash.ts`, `analyze/capabilities.ts`, `analyze/unicode.ts`,
   `analyze/patterns.ts`, `analyze/llm.ts`). Hash each segment (name, description,
   inputSchema) and derive the `CapabilitySet` in three passes: schema signals,
   annotation claims, optional cached LLM advisory. Run the Unicode and pattern
   detectors over every text field. See [CAPABILITIES.md](CAPABILITIES.md).
3. **Diff** (`analyze/differ.ts`). Compare segment hashes to see what changed, and
   compare capability sets to get a `CapabilityDelta` (`gained`, `lost`, `loosened`).
4. **Tier** (`analyze/tiers.ts`). Classify the change as tier 0 to 3 from the delta
   and the findings.
5. **Enforce** (`store/pending.ts`, `proxy/blocker.ts`). Tier 0 and 1 are logged and
   auto-pass. Tier 2 and 3 become a `PendingChange` in `.latch/pending.json`, and
   `tools/call` for that tool is blocked until the change is approved in `latch.lock`.

Every decision is appended to `.latch/events.jsonl` (`store/events.ts`).

## Approval flow

```
proxy detects tier-2 change ─► .latch/pending.json ─► latch review (terminal or --ui)
      ─► approve ─► latch.lock rewritten ─► git commit + PR ─► teammate reviews diff
      ─► merge ─► every machine's proxy now allows the new definition
```

Rejecting a change instead records its definition (server, tool and composite hash) in
`.latch/rejected.json`. The proxy blocks calls to the tool, whatever the tier, for as long as
the server serves that exact definition, and does not queue it again, even after a restart.
`latch rejected` lists rejections; `latch rejected remove <change id>` (or **Take back** on the
Review Queue) takes one back and logs an `unrejected` event. The definition is queued again the
next time a proxy sees the server's tool list.

`latch review --approve-safe` approves every tier 0 and 1 change in one `latch.lock` write. The
Review Queue does it per server, below the texts it shows, and names the changes it showed
(`POST /api/pending/approve-safe` takes their ids), so one queued meanwhile is not approved unread.
A running proxy then sends the client `notifications/tools/list_changed`, so an open chat can fetch
the approved text. `latch forget <server>` removes a server from `latch.lock` with
its pending changes and rejections. All three live in `store/decisions.ts`, shared by the CLI and
the review API, and run under the queue lock.

`latch verify` runs the same capture → tier pipeline in CI against every server in
`latch.lock` and exits non-zero on tier-2+ drift. See [LOCKFILE.md](LOCKFILE.md).

## Linking: consent, first run and the background sync

- **Consent per client.** Nothing is linked until the user connects that client: `latch setup`
  asks in a terminal, `--client` and `--all` (and the Windows installer's checkbox) are the
  answer, and the MCP Servers page has Connect and Disconnect. The answers live in
  `settings.json` (true, false, or not asked). A client never asked about is only reported.
- **Pin on first run.** Linking records a server in `latch.lock` with its program name, a hash of
  its launch line and `trustOnFirstUse`, and starts nothing. The proxy, which the client starts
  with the client's own env, pins the tools of the server's first complete `tools/list`
  (`pinFirstRun`), holding back every tier-3 tool: hidden instructions, obfuscation, cross-server
  references, and exec or credential access, the same rule such a tool meets if it appears later.
  A held tool is queued, blocked and withheld from the model until someone approves it. The other
  tools are callable at once, but nobody has read them: each pin is marked `unread`, its text is
  kept from the model and it is queued as a tier-0 change until a person approves it. Pinning
  happens only if the integrity record vouches for the `latch.lock` the proxy reads.
- **Background sync.** `latch watch` (`src/daemon/`) watches the folders of the client configs,
  syncs one second after a change and every minute: new servers of connected clients are linked,
  entries a client turned back are re-wrapped, entries of a moved install are repaired. It reads
  only the bytes appended to `events.jsonl` and shows desktop notifications (notify-send on Linux,
  a toast on Windows) for changes waiting at start, each change a proxy queues, blocked calls
  (repeats summed per minute), servers it just linked, `latch.lock` changed outside LatchVerify or
  found without a record, and clients found but not asked about. One watcher runs per state
  directory.

## The app and updates

- **The app** (`src/desktop/`, Electron) runs the same review server (`startUiServer`, loopback,
  port 0) and watcher as `latch review --ui` and `latch watch`, in one process, with a tray icon and
  native notifications. The proxies stay plain Node processes started by the MCP clients: one
  Electron process per machine, not per server. The window is sandboxed with context isolation;
  it may load only its own server's origin, opens no other window, and the preload exposes only
  the version and the two update calls. Closing it keeps the app in the tray. An installed app
  starts at login: an XDG autostart entry on Linux, a Run value named after the AppUserModelID on
  Windows; Settings turns it off. Only one instance runs. When a client starts a protected server
  and the installed app is not running (its `app.pid` is not alive), the proxy starts it hidden in
  the tray, with only the desktop session's variables: the server's env, keys included, stays in
  the proxy. A copy started while one runs exits, and a hidden start never shows the window.
- **Updates** (`src/update/`). Each release publishes `latest.json`: the version, notes and, per
  install kind (`windows-x86_64-inno`, `linux-x86_64-deb`, `linux-x86_64-pacman`,
  `linux-x86_64-tarball`), the installer's https URL, sha256 and an ed25519 signature over
  `latchverify-update\n{version}\n{platform}\n{sha256}\n{url}\n{sha256 of the notes}\n`, so nothing the
  app acts on or displays can change after signing. The public key is built in
  (`src/update/key.ts`); the private key exists only as the release workflow's secret. The app
  reads its install kind from the `install-kind` file its installer wrote, so a source checkout
  never updates. A manifest is capped at 1 MB and must parse; a bad signature is an error, a
  pre-release is never offered. The installer is downloaded only after the user clicks Install
  (capped at 512 MB), its sha256 is checked, and it is run: the Inno installer silently (it starts
  the app again), `pkexec apt-get install` or `pkexec pacman -U`, or the new archive's `install.sh`
  into the same prefix. Running proxies keep their files until their client restarts them.
  `LATCH_UPDATE_URL` replaces the manifest URL only in development mode, and only from the real
  environment: a `.env` file cannot set it. Inside Electron, entries the app writes start the
  bundled Node.js and CLI, never the app's own binary (`installLaunchFor`).

## Keys in client configs

Client configs hold the servers' API keys, in `env` and sometimes in arguments. LatchVerify
reads configs but never touches keys:

- Env values are dropped right after a config is parsed: detection keeps each entry's command,
  arguments and env variable names only. Edits write `command` and `args`, and delete only the
  two `LATCH_*` variables older versions added, by name.
- `latch.lock` holds a hash of each launch line and the program's name, never arguments.
  Messages, logs, the API and the dashboard show the program name only.
- LatchVerify never starts a server with a client's env: pinning happens on the first run,
  inside the proxy the client starts.
- No copy of a config is made. Copies earlier versions left (`<config>.<date>.bak`) are listed by
  `latch setup` and `latch init` for the user to delete.
- `tests/canary.test.ts` puts a fake key in the env and the arguments of every server of four
  clients, runs every command, the proxy and the API, and fails if the key appears in any
  output or any file LatchVerify wrote.

The one place a key passes through LatchVerify is the proxy the client starts: it receives the
server's env from the client and hands it to the server, in memory, as the client itself does.

## Threat model: what the proxy protects against, and what it does not

LatchVerify stands between a client and a server that may turn hostile after it was
approved: a rug pull through `list_changed`, a hidden instruction in a description, a new
capability. Within that, it also protects against the guarded server itself, which runs as
the same OS user as LatchVerify and can read and write the same files:

- **Its own approvals.** No `LATCH_*` variable reaches the server's environment, so it is
  not told where `latch.lock`, the review queue or the LLM API key are. Every lockfile
  LatchVerify writes is recorded in an HMAC-signed integrity record under a per-user key
  (`store/integrity.ts`), kept in the per-user LatchVerify directory, not in the state
  directory. A proxy refuses a `latch.lock` the record does not vouch for, keeps the version
  it trusts, and logs `lock_tampered`. `writeLockfile` refuses to write over such a file, so a
  normal approval or sync cannot sign the edit (the API answers 409). `latch lock accept` trusts
  an edit made by a person (a `git pull`, a merge); `latch lock restore` undoes it. A lockfile with
  no record is used, with a warning and a `lock_unrecorded` event, but never pins a first run. A
  same-user program can delete or forge records, so this detects careless tampering and does not
  stop a determined one.
- **The current directory.** A proxy starts wherever its client chose, so a `.env` there is not
  trusted to weaken anything: it cannot set `LATCH_INTEGRITY_DIR` or `LATCH_UPDATE_URL`, nor a
  `LATCH_LLM_BASE_URL` for a key from the environment, and `latch setup` and `latch watch` ignore
  its lockfile path. The installed app does not read `.env` at all.
- **Its tool descriptions.** The model never reads tool text nobody approved (`proxy/view.ts`), so
  the wording of an attack does not matter. `store/approved.ts` keeps the text of each definition
  that matched its pin, per user, beside the integrity records. It is used only when it hashes to the
  pinned record, so editing it gains nothing. Where the text was never seen (a lockfile that came
  through git, with the server already reworded), a notice takes the description's place.
- **A server's own text.** Its `instructions`, `serverInfo` and the descriptions of its prompts,
  arguments, resources and templates reach the model too. `proxy/server-text.ts` leaves them out
  until a person approves them, as one entry per server with the reserved name `(server text)`,
  pinned like a tool. Text that changes later shows in its approved version. Short labels (a prompt's
  name, a title of up to three words, a resource's name) pass, since a client needs them to list anything.
- **The review queue.** Editing `pending.json` does not unblock a tier-2 or tier-3 change:
  the proxy re-derives every change from the server's own tool list, and a change it has
  seen stays blocked in memory for the session. Taking a rejection back (`latch rejected remove`,
  or deleting its entry from `rejected.json`) queues the definition again: a tier-2 or tier-3 one
  stays blocked, a tier-0 or tier-1 one auto-passes as it would have without the rejection.

What it cannot do:

- **Judge text for you.** Phrase matching marks known wordings, several languages and common
  encodings as tier 3, which no bulk approval takes. Any other wording waits for you to read it, so an
  approval is only as good as that reading.
- **Check what a tool returns.** The result of a call, a prompt's messages and a resource's contents
  are data that changes with every call; they are passed on as they are.
- **Prevent a same-user attacker.** A program written against LatchVerify can read the
  integrity key, forge a record, or delete one before any proxy has seen it (a proxy accepts
  a lockfile with no record, so lockfiles written before integrity records existed keep
  working). Tamper detection stops generic and scripted edits, and `latch verify` in CI still
  catches a forged approval in the committed `latch.lock`. Real prevention needs the proxy
  to run as a separate OS account, which needs admin rights and changes how clients start
  servers.
- **Guard servers it does not wrap.** HTTP and SSE servers in a client config are left
  alone; bridge them to stdio (for example with `mcp-remote`) to put them behind the proxy.

## Why raw JSON-RPC instead of the MCP SDK

The official SDKs are built for writing clients and servers. They parse messages
into typed objects and re-serialize them. For a proxy that causes three problems:

1. **Unknown fields are lost.** SDK schemas strip or reject fields they do not model:
   vendor extensions, fields from a newer protocol revision, `_meta` keys. The
   client then receives something different from what the server sent, and the
   breakage is silent.
2. **Version coupling.** The proxy would only understand the protocol revision its
   SDK version understands. A raw proxy forwards new methods it has never seen.
3. **The proxy would become an endpoint.** An SDK client/server pair answers
   `initialize`, pings and capability negotiation itself. A transparent proxy must
   let the real endpoints negotiate with each other.

One exception keeps the client from reading what the proxy could not: a server line that is not JSON
is dropped, and one that is JSON but for `NaN` or `Infinity` is passed on with `null` for them.

So `proxy/transport.ts` reads stdin and the child's stdout with its own `readFrames`, one
JSON-RPC message per line, and keeps the original line (`Frame.raw`). Untouched
frames are written back byte-for-byte. Only messages the proxy rewrites or creates
(block errors, its own `tools/list` re-fetch, a tool list with tier-3 tools withheld) are
serialized.

## Module map

| Path | Responsibility |
|---|---|
| `src/schema/` | zod schemas and inferred types. The shared contract. |
| `src/proxy/transport.ts` | JSON-RPC types, line framing (capped at 64 MiB a line), spawning the child without LatchVerify's own variables |
| `src/proxy/interceptor.ts` | Routing frames to the three interception handlers |
| `src/proxy/blocker.ts` | Block verdict and the JSON-RPC error |
| `src/proxy/index.ts` | `startProxy` lifecycle, signal forwarding, SIGTERM/SIGKILL escalation, lockfile integrity checks |
| `src/analyze/*` | Hashing, capability extraction, detectors, diff, tiers, LLM pass |
| `src/store/*` | `latch.lock` and its integrity records, pending queue, rejections, event log (rotated at 5 MB), the shared file lock |
| `src/log.ts` | Leveled stderr logging (`LATCH_LOG_LEVEL`) |
| `src/commands/*` | One file per CLI command |
| `src/config/*` | Env loading, MCP client config detection and rewriting (env values dropped at parse) |
| `src/daemon/*` | Background sync (`sync.ts`), watcher (`watch.ts`) and desktop notifications (`notify.ts`) |
| `src/desktop/*` | The Electron app: window, tray, login start, update dialogs; pure helpers in `shell.ts` |
| `src/update/*` | Update manifest schema, signature check, download and install per package kind |
| `src/dev/*` | Demo presets for the Dev Tools page and `pnpm demo:add` (development only) |
| `src/ui/*` | hono review API, bound to 127.0.0.1, with the clients and settings endpoints |
| `web/` | React review UI |
