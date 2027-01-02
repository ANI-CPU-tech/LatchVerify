import { pinnedTools } from "@schema/index.js";
import { useEffect, useState } from "react";
import { ChevronRightIcon } from "../components/icons";
import { Select } from "../components/Select";
import { Badge, EmptyState, ErrorState, JsonView, LoadingState, PageHeader, Panel, inputClass } from "../components/ui";
import { useData } from "../lib/data";
import { capabilityChips, dateTime, isHighReach, plural, relativeTime, toolMatches } from "../lib/format";
import { type Query, href } from "../lib/router";
import { navigate } from "../lib/useRoute";

/**
 * Every tool pinned in latch.lock, filterable by server and by text (name, server or capability),
 * both kept in the route. Each row expands to its record.
 */
export function Tools({ server, query = {} }: { server: string | null; query?: Query }) {
  const { lockfile, reload } = useData();
  const [text, setText] = useState(query.q ?? "");
  // Follow the route when it changes from outside the box (Back, a link).
  useEffect(() => setText(query.q ?? ""), [query.q]);
  // Rows whose details are open. Details render only while open, so their rise plays on every open
  // (a closed <details> keeps its content in the DOM) and closed rows do not each build a JsonView.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string, isOpen: boolean) =>
    setOpen((current) => {
      const next = new Set(current);
      if (isOpen) next.add(key);
      else next.delete(key);
      return next;
    });

  const lock = lockfile.status === "ready" ? lockfile.data : null;
  const serverIds = lock ? Object.keys(lock.servers).sort() : [];
  const needle = (query.q ?? "").trim().toLowerCase();
  const tools = lock
    ? serverIds
        .filter((id) => server === null || id === server)
        .flatMap((id) => pinnedTools(lock.servers[id]!))
        .filter((tool) => toolMatches(tool, needle))
        .sort((a, b) => a.serverId.localeCompare(b.serverId) || a.name.localeCompare(b.name))
    : [];

  return (
    <>
      <PageHeader
        title="Approved Tools"
        description="Tool definitions pinned in latch.lock. The proxy forwards calls only to these exact definitions, and the model reads only text you approved."
      />

      {lockfile.status === "loading" && <LoadingState label="Loading latch.lock..." />}
      {lockfile.status === "error" && <ErrorState title="latch.lock could not be loaded." error={lockfile.error} onRetry={reload} />}

      {lock && (
        <Panel
          bodyClassName=""
          title={`${plural(tools.length, "tool")}${tools.some((tool) => tool.unread) ? `, ${tools.filter((tool) => tool.unread).length} to read` : ""}`}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <label className="sr-only" htmlFor="tool-server">
                Server
              </label>
              <Select
                id="tool-server"
                value={server ?? ""}
                options={[{ value: "", label: "All servers" }, ...serverIds.map((id) => ({ value: id, label: id }))]}
                onChange={(value) => navigate({ page: "tools", server: value || null, query: { q: query.q ?? "" } })}
              />
              <label className="sr-only" htmlFor="tool-search">
                Search tools
              </label>
              <input
                id="tool-search"
                type="search"
                placeholder="Name or capability"
                className={`${inputClass} w-44`}
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  navigate({ page: "tools", server, query: { q: event.target.value } }, { replace: true });
                }}
              />
            </div>
          }
        >
          {server !== null && !serverIds.includes(server) && <EmptyState title={`No server "${server}" in latch.lock`} />}
          {tools.length === 0 && (server === null || serverIds.includes(server)) && (
            <EmptyState title={needle ? "No tools match" : "No tools pinned"}>
              {needle ? "Try another name or capability." : <>Run <code className="font-mono">latch init</code> to pin your servers' tools.</>}
            </EmptyState>
          )}
          <ul className="divide-y">
            {tools.map((tool) => {
              const chips = capabilityChips(tool.capabilities);
              const reach = isHighReach(tool.capabilities);
              return (
                <li key={`${tool.serverId}/${tool.name}`}>
                  <details className="group" onToggle={(event) => toggle(`${tool.serverId}/${tool.name}`, event.currentTarget.open)}>
                    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 transition-colors duration-200 hover:bg-muted/50 [&::-webkit-details-marker]:hidden">
                      <span className="text-muted-foreground transition-[transform,color] duration-200 ease-out group-open:rotate-90 group-hover:text-foreground">
                        <ChevronRightIcon />
                      </span>
                      <span className="min-w-0 flex-1 basis-48">
                        <span className="block break-all font-mono text-sm font-semibold">{tool.name}</span>
                        <span className="block text-xs text-muted-foreground">{tool.serverId}</span>
                      </span>
                      <span className="flex min-w-0 flex-wrap gap-1 max-sm:pl-8 sm:basis-64">
                        {chips.length === 0 ? (
                          <Badge>no capabilities</Badge>
                        ) : (
                          chips.map((chip) => (
                            <Badge key={chip} tone={reach ? "warning" : "neutral"} className="max-w-full truncate">
                              {chip}
                            </Badge>
                          ))
                        )}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {tool.unread ? (
                          <Badge tone="info">Text to read</Badge>
                        ) : (
                          <>
                            {tool.approvedBy} ·{" "}
                            <time dateTime={tool.approvedAt} title={dateTime(tool.approvedAt)}>
                              {relativeTime(tool.approvedAt)}
                            </time>
                          </>
                        )}
                      </span>
                    </summary>
                    {open.has(`${tool.serverId}/${tool.name}`) && (
                    <div className="space-y-2 px-4 pb-4 motion-safe:animate-[ui-rise_0.25s_ease-out]">
                      {tool.unread && (
                        <p className="text-sm">
                          Calls work, but the model does not see this tool's text yet.{" "}
                          <a className="text-primary hover:underline" href={href({ page: "review", id: null })}>
                            Read and approve it
                          </a>
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">
                        Composite hash <code className="break-all font-mono">{tool.hashes.composite}</code> · spec {tool.specVersion}
                      </p>
                      <JsonView value={tool} label={`${tool.serverId}/${tool.name} record`} />
                    </div>
                    )}
                  </details>
                </li>
              );
            })}
          </ul>
        </Panel>
      )}
    </>
  );
}
