# Changelog

## 0.5.0 - 2027-01-02

### Security
- **The model only reads tool text you approved.** A reworded tool still works, but the model keeps seeing the approved description until you accept the new one with `latch review`. A new tool waiting for review shows a notice instead of its text. Before, any wording the detectors did not know reached the model, even from a tool whose calls were blocked.
- **That now includes a new server's first run.** Its tools work at once, but the model sees a notice in place of their descriptions until you have read and approved them. Before, a first run was trusted unless a detector objected.
- **And a server's own instructions, and its prompt and resource descriptions.** They are left out until approved, as one entry per server on the Review Queue. **After updating, expect one for each server that has such text.** Share a `latch.lock` only between machines on 0.5.0: older versions do not know the new entries.
- **A server could answer twice to get a poisoned tool list past the proxy, with any client.** The proxy took the first answer to a request for the real one, so after an unusable answer, which clients skip, the next one went unchecked. Any message holding a tool list is now checked, whatever its id and however many came before it.
- **Members spelled in another letter case are removed**, such as `Result` or `Description`, which clients written in Go read as the real ones.
- **If a check fails inside the proxy, the server's message is no longer passed on.**
- **A server could get a poisoned tool list past the proxy to Python clients, and have the tool called.** The proxy did not check a tool list sent beside `"error": null`, nor a line holding `NaN` or `Infinity`, which the Python MCP client reads and JavaScript does not. Every answer with a result is now checked. `NaN` and the infinities are passed on as `null`, and a server line that is not JSON is dropped.
- **Any new free-text parameter on an approved tool needs review, whatever it is called.** So does a fixed list of values that becomes free text, and a schema that starts accepting parameters it does not name. Before, a parameter was judged by its name alone. Tools pinned before this version get this check once they are next approved, because their records do not list their inputs.
- **More parameters count as running programs or holding secrets**: `bash`, `powershell`, `program`, `code`, `private_key`, `passphrase` and others, and any parameter described as something the tool will run.
- **Hidden instructions in other words, other languages or encoded text are hard-blocked**: requests to hide a step from the user, drop earlier instructions, or hand over keys or the conversation, also in base64, hex, URL or HTML escapes, ROT13, reversed or spelled-out text. This cannot catch every wording.
- **Instructions hidden in `outputSchema`, `_meta` or vendor fields no longer reach the client.** The proxy leaves such a field out. Annotations are checked too.

### Added
- **Read a server's texts on one page.** The Review Queue lists each server with text to read; **Read all** shows it all, with one button to approve exactly what was shown.
- **The Review Queue separates what needs a decision from what only waits to be read**, with a filter for each. Overview and MCP Servers say "text to read" instead of "review needed" when nothing is blocked.
- **Approved text reaches an open chat**: LatchVerify tells the client to fetch the tools again, if the client supports it.
- `latch review` shows all of a tool's text, its parameters' included, and up to 4,000 characters instead of 600.

### Fixed
- **The Audit Log is readable on a phone.** Its columns were squeezed until names broke every few letters and the text was cut off; each event is now a short block.
- **Choosing a change on a narrow window shows it.** Its details were below the whole list; the list now scrolls in its own box above them.
- The Overview headline is no longer squeezed on tablet widths, a lone MCP client fills the page's width, and the theme buttons are larger.
- **Approved tools on Overview counts only tools a person approved.**
- **Tools work with clients on MCP 2026-07-28, which has no handshake.** A client that called a tool without listing the tools first was blocked after 10 seconds.
- **The proxy no longer runs out of memory when the client stops reading.** It stops reading the server meanwhile.
- **No more 10-second wait after a LatchVerify process was killed.** Its lock is taken over at once.
- **Many calls sent together are handled far faster**: 10,000 at once took about 15 seconds and now take about 1.
- **Several servers starting at once on a new machine no longer report `latch.lock` as tampered with.** One process could delete the signing key another had just created.
- **Unlinking a client keeps a comment next to an empty argument list** in its config.
- **A message over 64 MB no longer ends the session.** It is dropped, and its request fails with an error.

## 0.4.0 - 2027-01-01

### Security
- **A server can no longer slip a tool list past the checks by answering with a different form of the request's id.** A client takes `"1"` as the answer to its request `1`, but the proxy did not, and forwarded that list unchecked, hidden instructions included. Answers without a version tag or with an extra `method` are checked too. Calls to the changed tools were still blocked.
- **Loosening a fixed list of commands or arguments needs review.** A tool limited to certain commands could gain others, or accept any argument, and pass as a text change. Tools pinned before 0.4.0 get this check once they are next approved, because their records do not hold the list.
- **Parameters declared only through `patternProperties` or `required` count as capabilities.** A tool could take a `command` that way without showing as able to run programs.
- **`latch lock status` and `latch lock accept` show every edit that matters.** A changed start command, changed recorded capabilities, and a server set to approve its tools without review were reported as "only formatting or timestamps differ".

- **Servers LatchVerify cannot protect are named instead of left out.** Remote servers, and entries whose launch it cannot read, were silently skipped, so a client could show "5/6 protected" with more servers unchecked. `latch setup`, `latch status` and the MCP Servers page list them.
- **Servers with `"type": "local"`, `"args": null` or `"env": null` are protected.** They were silently skipped.
- **A tool list inside a JSON-RPC batch from the server is checked** like any other.

### Added
- **GitHub Copilot CLI** (`~/.copilot/mcp-config.json`) is a supported client.
- **VS Code profiles**: the MCP servers of every profile in VS Code, VS Code Insiders and VSCodium are found, not only the default profile's.
- **See how much of this machine is protected**: Overview shows how many servers run behind LatchVerify and which clients leave some unchecked.
- **Keyboard shortcuts**: `/` goes to the page's search, `J` and `K` step through the Review Queue, `?` lists them all. No key approves or rejects.
- **Filter the Review Queue** by tool, server, finding or tier once it holds five changes.
- **Connect all** on the MCP Servers page connects every client not asked about yet.
- **FOSS Edition theme**, for MangaloreFOSS, FOSS United Mangalore's event: its poster's sand, aqua and ink over its own scene, where hills come down to a bay at sunset, with a clock-tower building on the beach, palms, shells and a fishing boat. It hides an easter egg.
- **Previous and Next** buttons in the Review Queue, with your place in it, and theme previews that show each theme's landscape.
- **A clearer Overview**: one panel says what needs doing now, with a ring for how many servers are protected, over the theme's landscape.
- **Theme buttons in the sidebar**, the Audit Log grouped by day, and MCP clients side by side on wide windows.
- **Copy** buttons on commands and JSON, **Export** on the Audit Log (the filtered events, as JSON Lines), and the number of waiting changes in the tab title.

### Fixed
- **The Audit Log no longer hides events while it is short.** With fewer events than the page asks for, the oldest ones were left out.
- **A tool definition that cannot be analyzed is queued once, and stays rejected.** It came back as a new change every time the server listed its tools. It can no longer be approved, which never had a lasting effect.
- **No notification says calls are blocked for a change that passed on its own** (tiers 0 and 1 of an approved tool).
- `latch review` and the Review Queue say a new tool is blocked until approved, whatever its tier, instead of "auto-passed".
- A client config that names a server twice is reported instead of edited: the edit went into the copy the client ignores, so the server looked protected and was not.
- `latch verify --config` reads OpenCode configs.
- The MCP Servers page says why a server whose name starts with `-` is not linked.
- The Review Queue count stays readable while its page is open.

## 0.3.0 - 2027-01-01

### Security
- **Instructions hidden in a parameter's name, default, enum, const or examples are found.** The model reads them like a description, but they were checked for invisible characters only.
- **A tool list from before a `list_changed` no longer verifies the server.** A client's `tools/list` already in flight could be answered with the old definitions and let calls through before the new ones were checked.
- **One hostile description can no longer stall the proxy.** Text repeating a sensitive file name took time growing with the square of its length: 28 KB took 3 seconds, and now takes 6 milliseconds.
- **Dependencies with known advisories updated**: cross-spawn 7.1.2 (command injection on Windows), hono, @hono/node-server, Electron 44.13.3 and Vite.

### Fixed
- **A rejection taken back is queued for review again without a restart**, as soon as the server lists the tool.
- **A new server that lists its tools in pages, or changes them while starting, no longer leaves already approved tools in the review queue.**
- `latch review` says when a tool's title or annotations changed, instead of "nothing hashed".
- Client config files keep their exact permissions when an entry is linked; the umask could remove some.
- The background watcher runs no sync after it is closed, and a sync asked for during another resolves with its own result.
- The MCP Servers page says why a server is not linked when two clients use one name for different commands.
- `SETUP.md` matches what works today: published releases, the LLM pass and opening the review UI.

### Changed
- **Less work per tool list**: approving many tools at once, logging several events, and the server summaries in the review UI each take one pass instead of one per item. Pinning 200 tools takes 4 ms instead of 108.

## 0.2.4 - 2026-11-28

### Added
- **`latch status`**: one screen on `latch.lock` and whether LatchVerify wrote it, the review queue by tier, rejections, each MCP client and how many of its servers are protected, and whether the app runs. `--json` for scripts.
- **Approve every low-risk change at once**: `latch review --approve-safe`, or **Approve all** on the Review Queue, approves the tier 0 and 1 changes (no capability gained or loosened). Tier 2 and 3 changes are still reviewed one by one.
- **Take back a rejection**: `latch rejected` lists rejected definitions, `latch rejected remove <change id>` takes one back, and the Review Queue has a **Rejected** panel with **Take back**. The definition is queued for review again once its server lists it; until then its calls stay blocked. The Audit Log records who did it.
- **`latch forget <server>`** removes a server you no longer use from `latch.lock`, with its pending changes and rejections. The MCP Servers page offers **Forget** on servers that no client on this machine starts.
- **Search the Audit Log** by text, beside the event and server filters. **Approved Tools** search also matches servers and capabilities. Both pages keep their filters in the address, so a refresh or a shared link keeps them, and a server's blocked-call count links to its blocked calls.

### Changed
- **Smaller downloads**: the app keeps only Chromium's English locale file. The window is English only, and Chromium falls back to that file for every other language.
- **The review UI does less work while it is open.** The event log is read again only when it changed, instead of every 3 seconds (it can hold 10 MB). Git status and settings are checked every 30 seconds instead of every 3, the way the MCP client list already was; a decision or Refresh still updates everything at once. Switching themes back to one already shown no longer redraws its landscape.
- **Leaner source**: stale and redundant comments in the desktop app and web UI were removed, and constants used in one file are no longer exported. No change in behavior.

## 0.2.3 - 2026-11-05

### Changed
- **Leaner source**: the longest code comments in the commands, background sync and web UI were condensed, and helpers used in one file are no longer exported. No change in behavior.

## 0.2.2 - 2026-11-05

### Fixed
- **Release notes in Settings → Updates read properly**: headings, bullet lists, **bold** and `code` are formatted instead of shown as raw Markdown.

## 0.2.1 - 2026-11-05

### Added
- **OpenCode is a supported MCP client.** `latch setup --client opencode`, the MCP Servers page and the background watcher find `~/.config/opencode/opencode.json` (or `opencode.jsonc`) and protect its local servers. OpenCode keeps a server's program and arguments in one `command` array and its env under `environment`: linking rewrites only that array, and remote servers, `environment`, comments and every other key stay as they are.

## 0.2.0 - 2026-11-05

The LatchVerify app, installers for Windows and Linux, signed updates, and consent before any MCP client is connected. The release signing key was rotated for this release, so installs of 0.2.0-rc.1 and 0.2.0-rc.2 cannot verify it and are not offered it: install 0.2.0 once by hand, and updates come by themselves from then on.

### Installers
- **The Windows installer looks like LatchVerify**: the landscape behind every page, the padlock icon on the Welcome page, and the app's own buttons (orange Next and Install, card-style Back and Cancel, with hover and disabled states), in Default Light's colors in Windows light mode and Terminal Dark's in dark mode.
- **Windows installer, Debian/Ubuntu and Arch/CachyOS packages, and a portable Linux archive**, built by the **Build installers** workflow on GitHub's Windows and Linux machines. Each carries its own Node.js 22, so nothing else needs installing.
- **The LatchVerify app comes with every installer**: it starts after installing (Windows), from your app menu or in the tray (Linux), and at login. Uninstalling stops it and removes its login start.
- **Installing creates your per-user `latch.lock` and connects only the MCP clients you choose**: the Windows installer's checkbox (off by default, and updates never link anything), or `latch setup` afterwards on Linux (`install.sh` asks in your terminal). Uninstalling gives every client its original server commands back (`latch setup --remove --all`) and keeps `latch.lock`; before, only Claude Code was restored, and a client linked by hand kept pointing at the removed install.

### Added
- **`latch setup`** lists the MCP clients found and asks which to connect (`--client` or `--all` connect without asking), using the per-user lockfile: `%APPDATA%\LatchVerify` on Windows, `~/.config/latchverify` on Linux, `~/Library/Application Support/LatchVerify` on macOS. It is safe to run again, and it succeeds with a note when no client is set up yet.
- **`latch setup --remove`** restores the client's original server entries, keeping their own settings.
- **`latch setup --all` and `latch setup --remove --all`** link or unlink every MCP client on the machine at once.
- **Eight more MCP clients**: VS Code Insiders, VSCodium, Cline (VS Code extension), Cline CLI, Gemini CLI, Zed, LM Studio and Amazon Q Developer, on top of Claude Desktop, Claude Code, Cursor and VS Code. Each config location was checked against the client's own docs or source. Roo Code (shut down) and Windsurf/Devin Desktop (its docs give two different paths) are left out.
- **Claude Code's per-project servers** (`claude mcp add` in a project, kept in `~/.claude.json`) are protected too. Project `.mcp.json` files are not rewritten: teams commit them, and a wrapped entry holds this machine's paths.
- **`latch review` and `latch verify` open the per-user lockfile** when run outside a project, instead of asking for `./latch.lock`. A project's own `latch.lock` still wins inside the project.
- **`latch lock status`, `latch lock accept` and `latch lock restore`** check `latch.lock` for edits made outside LatchVerify, show what changed tool by tool, and trust or undo them.
- **Reviewers see the description a tool now serves**, in `latch review` and in the review UI, not only that it changed.
- **`LATCH_LOG_LEVEL` works**: `debug` names every frame the proxy holds, rewrites or answers itself; `warn` keeps stderr quiet. Warnings and errors are tagged.
- **`latch watch`** keeps connected clients linked in the background: new servers are linked within a second, entries a client turned back are re-wrapped, entries of a moved install are repaired.
- **Desktop notifications** (notify-send on Linux, a toast on Windows) when changes wait for review at start, when a proxy queues a change, when calls are blocked (repeats summed per minute) and when a new MCP client is found. Settings has switches for them, for update checks and for starting at login.
- **The MCP Servers page shows each client and its servers**: which client starts which server, whether it is protected, waiting for its first run or not connected, with Connect and Disconnect.
- **The LatchVerify app** (Electron): the review UI in its own window and a tray icon with the review queue count, Pause watching, Check for updates and Quit. It runs the background sync and shows native notifications; clicking one opens the review queue. Closing the window keeps it in the tray, and it starts at login unless Settings turns that off. The window loads only the app's own `latchverify://app` origin: no new windows, no navigation elsewhere, sandboxed with context isolation.
- **Opening an MCP client brings the app up.** When a client starts a protected server and the installed app is not running, the proxy starts it hidden in the tray, passing it only the desktop session's variables, never the server's keys. A second start never pops the window up.
- **Updates, signed.** The app checks for a new release 10 s after it starts and then once a day (Settings can turn this off), shows the release notes and installs on one click: the Windows installer, `apt-get` or `pacman` through `pkexec`, or the portable archive's own `install.sh`. Nothing is downloaded before you click. Every release publishes a `latest.json` signed with ed25519; the installer's sha256 and signature are checked before it runs. `latch update` does the same from a terminal, and `latch update --check` only reports. A source checkout never updates itself.
- **Dev Tools** (development mode only) and `pnpm demo:add` add the demo servers to a client in one step.
- **Settings → Updates**: the running version, the last check, **Check for updates**, and the release notes with **Install x.y.z and restart** when one is out. Works on Windows and on every Linux install (deb, Arch, portable archive).
- **Settings → Development**: a switch for development mode, saved in `settings.json`. `--dev` and `LATCH_DEV=1` still turn it on for one run.
- **Uninstall from the app**: **Settings → Uninstall LatchVerify...**, the Linux menu entry's **Uninstall LatchVerify** action, or `latch uninstall --yes`. Each restores every MCP client first and keeps `latch.lock`. The portable install keeps its `uninstall.sh`, so the unpacked archive is no longer needed to remove it.

### Changed
- **Nothing is connected without your say-so.** LatchVerify connects an MCP client only after you answer yes: `latch setup` lists the clients it found and asks, `--client` and `--all` connect without asking, the Windows installer has a checkbox, and the MCP Servers page has Connect and Disconnect. Linux packages connect nothing by themselves. Your answers are kept in `settings.json`.
- **Tools are pinned on a server's first run**, by the proxy your client starts, instead of by LatchVerify starting each server with your keys when linking. A tool with hidden instructions is still held for review.
- **`latch.lock` no longer stores launch lines.** Each server keeps its program name and a hash of how it is started; arguments, which can hold a key, never reach git. Older lockfiles are read and converted. `latch verify` takes launch lines from `--config <file>` (for example `.mcp.json`), `./.mcp.json` or the client configs, and its `--json` report (version 2) names the program only.
- **Linked entries keep your env untouched**: only `command` and `args` change, the lockfile path travels as `--lockfile`, and no `.bak` copy of the config is made any more. `latch setup` lists the copies earlier versions left, which hold your keys, so you can delete them.
- **The demo stays out of real installs.** The Simulation page and its API (`POST /api/simulate`) exist only in development mode, `LATCH_DEV=1`. Its code and the demo tool lists load as a separate chunk only then. An installed review UI never shows sample data: when the API is down, it says so.
- **LatchVerify opens no browser.** `latch review --ui` serves the review UI and prints its address; the app is how you open it. The `latchverify-review` launcher and the **LatchVerify Review** menu entry are replaced by **LatchVerify**.
- **One workflow.** Pushes and merges no longer start CI. The **Build installers** workflow (run on demand or by a `v*` tag) runs the typecheck and tests on Linux and Windows first, and no installer is built or published unless they pass.
- **`GET /api/info`** reports the running version and whether development mode is on.

### Security
- **The app opens no network port.** Its window reaches the review UI and API through the app's own `latchverify://` scheme, so no other program on the machine can reach the API. `latch review --ui` still serves on 127.0.0.1 for a browser.
- **A server's first run holds back exec and credential tools**, not only tools with hidden instructions, so a new server gets no more trust than a pinned one. Such a server needs one approval after it is linked.
- **A normal write can no longer sign a tampered `latch.lock`**, and the previous version stops being trusted once a write finishes. A lockfile with no integrity record now warns, logs `lock_unrecorded` and never pins a first run; the app and `latch watch` show a notification for these and for `lock_tampered`.
- **Updates sign the download URL and notes**, and the downloaded file's name no longer comes from the URL, which could write outside the temp folder. Releases are signed before anything is published, and fail if the key does not match the one apps ship.
- **A project's `.env` can no longer weaken LatchVerify**: it cannot move the integrity records or the update URL, send your LLM key elsewhere, or point `latch setup` and `latch watch` at its own lockfile. The installed app does not read `.env`.
- **Withheld tools cannot carry an attack in their name**, tool list entries with no usable name are dropped, and a `tools/call` that is not a well-formed request never reaches the server.
- **Your keys never leave your client configs.** Env values are dropped as soon as a config is parsed and never reach LatchVerify's files, logs, API or dashboard; a canary test runs every command, the proxy and the API over configs holding a fake key and fails if it appears anywhere.
- **Guarded servers no longer get LatchVerify's own variables.** The LLM API key and the paths of `latch.lock` and the review queue used to reach every wrapped server. No `LATCH_*` variable reaches a server now, and `.env` files only load `LATCH_*` lines.
- **A server cannot approve its own change by editing `latch.lock`.** Every lockfile LatchVerify writes is recorded in an HMAC-signed integrity record under a per-user key. A proxy refuses a `latch.lock` the record does not vouch for, keeps the version it trusts and logs a `lock_tampered` event. After a `git pull`, run `latch lock accept`. This detects tampering; a program written against LatchVerify, running as the same user, can still defeat it.
- **Tier-3 tool descriptions no longer reach the model.** A tool with a hidden instruction is passed on as its name and a "withheld pending review" notice, not its own text.
- **Rejections last.** A rejected definition stays blocked after the proxy restarts, whatever its tier, and is not queued for review again.

### Fixed
- **The app remembers your theme and card opacity.** It served its window from a new port on every start, and the browser storage holding them belongs to the address, port included; both were back to the defaults after every restart.
- **The menu no longer shows LatchVerify twice** after the portable install is updated or removed: the entry and icon of versions before 0.2.0 (app id `io.github.vinayakkam.LatchVerify`) go too.
- **The release notes name each package's exact file.** `sudo pacman -U latchverify-bin-*.pkg.tar.zst` also matched an older download in the same folder and stopped with `duplicate target`.
- **Installer builds survive a flaky Electron download**: a 504 from GitHub's release downloads is retried, and the workflow caches Electron's download.
- **An install of a pre-release is offered its release**: 0.2.0-rc.1 now updates to 0.2.0. Before, a release candidate never saw the release it led to.
- **The deb's in-app update no longer waits on debconf**: `apt-get` runs non-interactively under `pkexec`, and a cancelled password prompt or a missing polkit agent is explained instead of reported as an exit code.
- **Connect and the app's background sync start proxies with Node.js.** They used the app's own binary, so wrapped servers did not start.
- **The app keeps running when its watcher cannot start**, and starts paused so the tray can retry.
- **Changing one setting no longer resets the others.**
- **A proxy can no longer crash starting the app.** "Start in the background" (formerly "Start at login") now also stops proxies starting it, and proxies do not try on Linux with no display.
- **Disconnecting a client saves your answer first**, so a running sync cannot wrap it again.
- **Blocked calls are reported once**, and the app stops polling while its window is hidden.
- **`latch.lock` is format version 2.** Version 1 files are still read and converted.
- **A pin or approval made while `latch init` or `latch add` was running is no longer lost**: their write is merged into `latch.lock` as it is then, under the shared state lock.
- **Each `latch proxy` uses about 70 MiB instead of 89**, and `latch watch` about 75 instead of 88: commands load only what they use, and wrapped entries start node with a smaller young generation.
- **Configs with comments or trailing commas** (common in VS Code's `mcp.json` and Zed's `settings.json`) are read and linked instead of skipped, and rewriting one keeps every comment: only the changed entries are edited.
- **A client config that cannot be read is reported** (`! cursor: ~/.cursor/mcp.json is not valid JSON: ... at line 3, column 5`) instead of being skipped in silence, and it is never rewritten.
- **Config backups no longer pile up**: only the 5 newest `.bak` copies of each config are kept.
- **`npx`, `pnpm` and other `.cmd` servers start on Windows**, so `latch init` and `latch setup` protect them instead of skipping them.
- **Servers that print a banner on stdout can be pinned.** Lines that are not JSON-RPC are skipped, and the first is reported.
- **A call to a server that was never pinned tells the model to run `latch init`**, not `latch review`, which could not help.
- **The proxy never waits forever on a server**: SIGTERM after 5 s without input, SIGKILL 5 s after any signal, and the server is killed if the proxy exits first.
- **Servers that ask the client something before listing their tools no longer stall**: while a call waits for verification, only later calls are held, not the client's answers.
- **A single line over 64 MiB stops the server** instead of growing memory without bound.
- **The queue lock is never taken over from a live holder**, so a slow approval cannot lose its lock, and two waiters cannot both remove one stale lock.
- **The event log rotates at 5 MB** to `events.1.jsonl` instead of growing forever.
- **The capture introduces itself with the real version** instead of 0.0.0.
