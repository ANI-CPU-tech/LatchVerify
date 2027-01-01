import type { Rejection } from "@schema/index.js";
import { useEffect, useState } from "react";
import { ChangeDetail, type ChangeActions } from "../components/ChangeDetail";
import { PendingList } from "../components/PendingList";
import { TierBadge } from "../components/TierBadge";
import { EmptyState, ErrorState, LoadingState, PageHeader, Panel, buttonClass, inputClass } from "../components/ui";
import { ApiUnreachableError, approveChange, approveLowRisk, rejectChange, unrejectChange, type ReviewItem } from "../lib/api";
import { describeError, useData } from "../lib/data";
import { changeMatches, dateTime, lowRiskChanges, plural, relativeTime, sentence } from "../lib/format";
import { shortcutOf } from "../lib/shortcutEvent";
import { navigate } from "../lib/useRoute";

/** From this many changes on, the queue has a filter. */
const FILTER_FROM = 5;

/**
 * The sample queue (lib/mock.ts) while the API is unreachable, under the Vite dev server only.
 * `vite build` sets MODE to "production" whatever NODE_ENV says (DEV follows NODE_ENV), so the
 * condition is constant there and the import and the data are dropped from the bundle.
 */
function useSampleItems(unreachable: boolean): ReviewItem[] | null {
  const [items, setItems] = useState<ReviewItem[] | null>(null);
  useEffect(() => {
    if (import.meta.env.MODE === "development" && unreachable) {
      let current = true;
      void import("../lib/mock").then((module) => current && setItems(module.mockReviewItems));
      return () => {
        current = false;
      };
    }
  }, [unreachable]);
  return unreachable ? items : null;
}

/**
 * The review queue. Approve and Reject go to the review API; the queue is then refetched, since
 * the proxy may have queued more changes meanwhile. With no API to talk to, the Vite dev server
 * shows sample data, labeled, with both actions disabled; a real install says the API is down.
 */
export function Review({ selectedId }: { selectedId: string | null }) {
  const { pending, rejected, reload } = useData();
  const [announcement, setAnnouncement] = useState("");
  // Decided changes stay hidden while the refetch runs, so they cannot be decided twice.
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());

  const unreachable = pending.status === "error" && pending.error instanceof ApiUnreachableError;
  const sampleItems = useSampleItems(unreachable);
  const sample = sampleItems !== null;
  const items: ReviewItem[] = (pending.status === "ready" ? pending.data : (sampleItems ?? [])).filter(
    (item) => !decided.has(item.change.id),
  );
  const [filter, setFilter] = useState("");
  // Once shown, the box stays while it holds text, or a shrinking queue would hide what filters it.
  const filterable = items.length >= FILTER_FROM || filter !== "";
  const shown = filterable ? items.filter((item) => changeMatches(item.change, filter.trim())) : items;
  // An unknown, stale or filtered-out id falls back to the first item, so the selection always exists.
  const selected = shown.find((item) => item.change.id === selectedId) ?? shown[0];

  const position = selected ? shown.indexOf(selected) : -1;
  const step = (by: number) => {
    const target = shown[position + by];
    if (target) navigate({ page: "review", id: target.change.id }, { replace: true });
  };

  // J and K step through the queue from anywhere on the page.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = shortcutOf(event);
      if (!selected || (shortcut !== "next" && shortcut !== "previous")) return;
      event.preventDefault();
      step(shortcut === "next" ? 1 : -1);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });

  /** After a decision: say what happened, select the neighbour, refetch everything. */
  const settle = (id: string, message: string) => {
    const index = shown.findIndex((item) => item.change.id === id);
    const next = shown[index + 1] ?? shown[index - 1];
    setDecided((current) => new Set(current).add(id));
    setAnnouncement(message);
    navigate({ page: "review", id: next?.change.id ?? null });
    reload();
  };

  const name = (id: string) => {
    const change = items.find((item) => item.change.id === id)?.change;
    return change ? `${change.serverId}/${change.toolName}` : id;
  };

  const actions: ChangeActions | undefined =
    pending.status === "ready"
      ? {
          onApprove: async (id) => {
            await approveChange(id);
            settle(id, `Approved ${name(id)}. latch.lock was updated: commit it and open a pull request.`);
          },
          onReject: async (id) => {
            await rejectChange(id);
            settle(id, `Rejected ${name(id)}. The tool stays blocked; latch.lock was not changed.`);
          },
        }
      : undefined;

  return (
    <>
      <PageHeader
        title="Review Queue"
        description="Tool definitions that differ from latch.lock, highest tier first. The proxy blocks tier 2 and 3 until you decide."
      />

      {/*
        The live region stays mounted so screen readers announce each decision; each new message
        rises in inside it (keyed, so it replays per decision).
      */}
      <p aria-live="polite" className={announcement ? "rounded-md border border-success/30 bg-success/10 px-3 py-2 text-sm text-success" : "sr-only"}>
        <span key={announcement} className="block motion-safe:animate-[ui-rise_0.3s_ease-out]">
          {announcement}
        </span>
      </p>

      {sample && pending.status === "error" && (
        <div role="status" className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm">
          <p className="font-medium text-warning">Showing sample data: the review API is not reachable.</p>
          <p className="mt-1 text-muted-foreground">
            {sentence((pending.error as Error).message)} Start it with <code className="font-mono">pnpm ui</code> or{" "}
            <code className="font-mono">latch review --ui</code>, then refresh. Approve and Reject are disabled until it is running.
          </p>
        </div>
      )}

      {pending.status === "loading" && <LoadingState label="Loading the review queue..." />}
      {pending.status === "error" && !sample && (
        <ErrorState title={unreachable ? "The review API is not running." : "The review queue could not be loaded."} error={pending.error} onRetry={reload} />
      )}

      {pending.status === "ready" && items.length === 0 && (
        <Panel>
          <EmptyState title="Nothing to review">Every tool definition the proxy has seen matches latch.lock.</EmptyState>
        </Panel>
      )}

      {actions && (
        <LowRiskBar
          items={items}
          onApproved={(ids, message) => {
            setDecided((current) => new Set([...current, ...ids]));
            setAnnouncement(message);
            reload();
          }}
        />
      )}

      {items.length > 1 && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          {filterable && (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <label className="sr-only" htmlFor="queue-filter">
                Filter the queue
              </label>
              <input id="queue-filter" type="search" placeholder="Tool, server, finding or tier 3" className={`${inputClass} w-64`} value={filter} onChange={(event) => setFilter(event.target.value)} />
              <span role="status" className="text-muted-foreground">
                {filter.trim() === "" ? plural(items.length, "change") : `${shown.length} of ${plural(items.length, "change")}`}
              </span>
            </div>
          )}
          {selected && shown.length > 1 && (
            <div role="group" aria-label="Step through the queue" className="flex items-center gap-2 text-sm">
              <button type="button" className={buttonClass("secondary", "sm")} disabled={position === 0} onClick={() => step(-1)} title="Previous change (K)">
                Previous
              </button>
              <button type="button" className={buttonClass("secondary", "sm")} disabled={position === shown.length - 1} onClick={() => step(1)} title="Next change (J)">
                Next
              </button>
              <span className="text-muted-foreground">
                Change {position + 1} of {shown.length}
              </span>
            </div>
          )}
        </div>
      )}
      {items.length > 0 && shown.length === 0 && (
        <Panel>
          <EmptyState title="No changes match">
            <button type="button" className={`${buttonClass("secondary", "sm")} mt-2`} onClick={() => setFilter("")}>
              Clear the filter
            </button>
          </EmptyState>
        </Panel>
      )}

      {selected && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
          <PendingList items={shown} selectedId={selected.change.id} />
          <ChangeDetail key={selected.change.id} item={selected} actions={actions} />
        </div>
      )}

      {rejected.status === "ready" && rejected.data.length > 0 && (
        <RejectedPanel
          list={rejected.data}
          onRemoved={(entry) => {
            setAnnouncement(`Took back the rejection of ${entry.serverId}/${entry.toolName}. It is queued for review again once its server lists it.`);
            reload();
          }}
        />
      )}
    </>
  );
}

/** Approve every tier 0 and 1 change (no capability gained or loosened) in one step. */
function LowRiskBar({ items, onApproved }: { items: ReviewItem[]; onApproved: (ids: string[], message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const safe = lowRiskChanges(items.map((item) => item.change));
  if (safe.length === 0) return null;
  const approve = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await approveLowRisk();
      const skipped = result.skipped > 0 ? ` ${plural(result.skipped, "change")} could not be recorded and stay queued.` : "";
      onApproved(
        safe.map((change) => change.id),
        `Approved ${plural(result.approved, "low-risk change")}. latch.lock was updated: commit it and open a pull request.${skipped}`,
      );
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-card-glass px-4 py-3 text-sm shadow-card backdrop-blur-sm">
      <p>
        <span className="font-medium">{plural(safe.length, "low-risk change")}</span>
        <span className="text-muted-foreground"> (tier 0 or 1: no capability gained or loosened)</span>
        {error && <span role="alert" className="block text-destructive">{sentence(error)}</span>}
      </p>
      <button type="button" className={buttonClass("primary", "sm")} disabled={busy} onClick={() => void approve()}>
        {busy ? "Approving..." : `Approve ${safe.length === 1 ? "it" : `all ${safe.length}`}`}
      </button>
    </div>
  );
}

/** Rejected definitions, which proxies keep blocking, each with Take back. */
function RejectedPanel({ list, onRemoved }: { list: Rejection[]; onRemoved: (entry: Rejection) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const remove = async (entry: Rejection) => {
    setBusy(entry.changeId);
    setError(null);
    try {
      await unrejectChange(entry.changeId);
      onRemoved(entry);
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Panel title={`Rejected (${list.length})`} bodyClassName="">
      <p className="border-b px-4 py-2 text-xs text-muted-foreground">
        Calls to these definitions stay blocked. Taking a rejection back queues the definition for review again once its server lists it.
      </p>
      {error && (
        <p role="alert" className="border-b px-4 py-2 text-sm text-destructive">
          {sentence(error)}
        </p>
      )}
      <ul className="divide-y">
        {[...list].reverse().map((entry) => (
          <li key={entry.changeId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
            <span className="min-w-0 flex-1 basis-48">
              <span className="block break-all font-mono text-sm font-semibold">{entry.toolName}</span>
              <span className="block text-xs text-muted-foreground">
                {entry.serverId} · rejected{" "}
                <time dateTime={entry.rejectedAt} title={dateTime(entry.rejectedAt)}>
                  {relativeTime(entry.rejectedAt)}
                </time>
              </span>
            </span>
            <TierBadge tier={entry.tier} />
            <button type="button" className={buttonClass("secondary", "sm")} disabled={busy !== null} onClick={() => void remove(entry)}>
              {busy === entry.changeId ? "Taking back..." : "Take back"}
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
