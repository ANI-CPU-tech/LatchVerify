import type { LatchEvent } from "@schema/index.js";
import { Select } from "../components/Select";
import { Fragment, useEffect, useState } from "react";
import { Badge, EmptyState, ErrorState, LoadingState, PageHeader, Panel, buttonClass, inputClass } from "../components/ui";
import { MAX_EVENTS } from "../lib/api";
import { useData } from "../lib/data";
import { EVENT_KINDS, dateTime, dayLabel, describeEvent, eventLines, eventTitle, filterEvents, relativeTime, type EventFilter } from "../lib/format";
import type { Query } from "../lib/router";
import { navigate } from "../lib/useRoute";

const PAGE_SIZE = 100;

/** Saves `events` to a file on this machine; nothing is sent anywhere. */
function saveEvents(events: readonly LatchEvent[]): void {
  const url = URL.createObjectURL(new Blob([eventLines(events)], { type: "application/x-ndjson" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `latch-events-${new Date().toISOString().slice(0, 10)}.jsonl`;
  link.click();
  // The download reads the URL after this task, so it is not released at once.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * .latch/events.jsonl, newest first, filterable by kind, server and text. The filters live in the
 * route's query, so a refresh or a shared link keeps them.
 */
export function Audit({ query = {} }: { query?: Query }) {
  const { events, reload } = useData();
  const filter: EventFilter = { kind: query.kind ?? "", server: query.server ?? "", q: query.q ?? "" };
  const [text, setText] = useState(filter.q ?? "");
  const [shown, setShown] = useState(PAGE_SIZE);
  // Follow the route when it changes from outside the box (Back, a link).
  useEffect(() => setText(query.q ?? ""), [query.q]);
  const update = (patch: EventFilter) => {
    setShown(PAGE_SIZE);
    navigate({ page: "audit", query: { ...filter, ...patch } as Query }, { replace: true });
  };

  const log = events.status === "ready" ? events.data : [];
  const servers = [...new Set(log.map((event) => event.serverId))].sort();
  const filtered = filterEvents(log, filter).reverse();
  const filtering = Boolean(filter.kind || filter.server || filter.q);

  return (
    <>
      <PageHeader
        title="Audit Log"
        description={`Every decision the proxy and reviewers made, from .latch/events.jsonl (the newest ${MAX_EVENTS}).`}
      />

      {events.status === "loading" && <LoadingState label="Loading the event log..." />}
      {events.status === "error" && <ErrorState title="The event log could not be loaded." error={events.error} onRetry={reload} />}

      {events.status === "ready" && (
        <Panel
          bodyClassName=""
          title={`${filtered.length} ${filtered.length === 1 ? "event" : "events"}`}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <label className="sr-only" htmlFor="audit-kind">
                Event kind
              </label>
              <Select
                id="audit-kind"
                value={filter.kind ?? ""}
                options={[{ value: "", label: "All events" }, ...EVENT_KINDS.map((value) => ({ value, label: eventTitle(value) }))]}
                onChange={(value) => update({ kind: value })}
              />
              <label className="sr-only" htmlFor="audit-server">
                Server
              </label>
              <Select
                id="audit-server"
                value={filter.server ?? ""}
                options={[{ value: "", label: "All servers" }, ...servers.map((id) => ({ value: id, label: id }))]}
                onChange={(value) => update({ server: value })}
              />
              <label className="sr-only" htmlFor="audit-search">
                Search events
              </label>
              <input
                id="audit-search"
                type="search"
                placeholder="Search events"
                className={`${inputClass} w-40`}
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  update({ q: event.target.value });
                }}
              />
              <button type="button" className={buttonClass("secondary", "sm")} disabled={filtered.length === 0} onClick={() => saveEvents([...filtered].reverse())} title="Save these events as JSON Lines, oldest first">
                Export
              </button>
              {filtering && (
                <button type="button" className={buttonClass("ghost", "sm")} onClick={() => navigate({ page: "audit" }, { replace: true })}>
                  Clear
                </button>
              )}
            </div>
          }
        >
          {filtered.length === 0 ? (
            <EmptyState title={log.length === 0 ? "No events yet" : "No events match"}>
              {log.length === 0 ? "The proxy writes here once a client starts a wrapped server." : "Change the filters."}
            </EmptyState>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm max-sm:block">
                <thead className="max-sm:sr-only bg-muted/60 text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">
                      When
                    </th>
                    <th scope="col" className="px-4 py-2 font-medium">
                      Event
                    </th>
                    <th scope="col" className="px-4 py-2 font-medium">
                      Server / tool
                    </th>
                    <th scope="col" className="px-4 py-2 font-medium">
                      Detail
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y max-sm:block">
                  {filtered.slice(0, shown).map((event, i) => {
                    const text = describeEvent(event);
                    const day = dayLabel(event.at);
                    const before = filtered[i - 1];
                    return (
                      <Fragment key={`${event.at}-${i}`}>
                      {(!before || dayLabel(before.at) !== day) && (
                        <tr className="bg-muted/40 max-sm:block">
                          <th scope="colgroup" colSpan={4} className="max-sm:block px-4 py-1.5 font-display text-xs font-bold">
                            {day}
                          </th>
                        </tr>
                      )}
                      <tr className="align-baseline transition-colors hover:bg-muted/40 max-sm:flex max-sm:flex-wrap max-sm:items-baseline max-sm:justify-between max-sm:gap-x-3 max-sm:gap-y-1 max-sm:px-4 max-sm:py-3">
                        <td className="whitespace-nowrap px-4 py-2 text-xs text-muted-foreground max-sm:order-2 max-sm:p-0">
                          <time dateTime={event.at} title={dateTime(event.at)}>
                            {relativeTime(event.at)}
                          </time>
                        </td>
                        <td className="px-4 py-2 max-sm:order-1 max-sm:p-0 sm:whitespace-nowrap">
                          <Badge tone={text.tone}>{text.title}</Badge>
                        </td>
                        <td className="px-4 py-2 font-mono text-xs [overflow-wrap:anywhere] max-sm:order-3 max-sm:w-full max-sm:p-0">{text.subject}</td>
                        <td className="px-4 py-2 text-xs max-sm:order-4 max-sm:w-full max-sm:p-0 max-sm:text-muted-foreground">{text.detail}</td>
                      </tr>
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {filtered.length > shown && (
            <div className="border-t p-3 text-center">
              <button type="button" className={buttonClass("secondary", "sm")} onClick={() => setShown((n) => n + PAGE_SIZE)}>
                Show {Math.min(PAGE_SIZE, filtered.length - shown)} more
              </button>
            </div>
          )}
        </Panel>
      )}
    </>
  );
}
