import { onlyHidesText } from "@schema/index.js";
import { type KeyboardEvent, useEffect, useRef } from "react";
import type { ReviewItem } from "../lib/api";
import { changeName, plural, relativeTime } from "../lib/format";
import { navKeyTarget } from "../lib/nav";
import { href } from "../lib/router";
import { navigate } from "../lib/useRoute";
import { TierBadge } from "./TierBadge";

interface Props {
  items: ReviewItem[];
  selectedId: string;
}

/**
 * The queue as links: each change has its own URL (#/review/<id>). From a focused change, Up and
 * Down (Home and End too, wrapping at the ends) move focus through the queue and select the change
 * they land on. That replaces the history entry, so stepping through is not a trail of Back steps.
 */
export function PendingList({ items, selectedId }: Props) {
  const list = useRef<HTMLUListElement>(null);
  // Where the list scrolls on its own, keep the selected change in view; the page itself stays put.
  useEffect(() => {
    const box = list.current;
    const item = box?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!box || !item || box.scrollHeight <= box.clientHeight) return;
    const [outer, inner] = [box.getBoundingClientRect(), item.getBoundingClientRect()];
    if (inner.top < outer.top) box.scrollTop += inner.top - outer.top - 8;
    else if (inner.bottom > outer.bottom) box.scrollTop += inner.bottom - outer.bottom + 8;
  }, [selectedId]);
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const links = [...event.currentTarget.querySelectorAll<HTMLAnchorElement>("a[href]")];
    const index = links.indexOf(event.target as HTMLAnchorElement);
    if (index < 0) return;
    const next = navKeyTarget(event.key, index, links.length, "sidebar");
    const item = next === null ? undefined : items[next];
    if (next === null || !item) return;
    event.preventDefault();
    links[next]!.focus();
    navigate({ page: "review", id: item.change.id }, { replace: true });
  };

  return (
    <nav aria-label="Pending changes">
      <ul ref={list} className="space-y-2 max-lg:max-h-64 max-lg:overflow-y-auto max-lg:rounded-md max-lg:border max-lg:bg-card-glass max-lg:p-2" onKeyDown={onKeyDown}>
        {items.map(({ change }) => {
          const selected = change.id === selectedId;
          return (
            <li key={change.id}>
              <a
                href={href({ page: "review", id: change.id })}
                aria-current={selected ? "true" : undefined}
                className={`block rounded-md border p-3 bg-card transition-colors hover:bg-muted ${
                  selected ? "border-primary shadow-card ring-1 ring-primary" : ""
                }`}
              >
                <span className="block break-words font-mono text-sm font-semibold">{changeName(change)}</span>
                <span className="mt-1.5 block">
                  <TierBadge tier={change.tier} change={change} />
                </span>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {change.serverId} · {onlyHidesText(change) ? "not read yet" : change.before ? "changed" : "new tool"} · {change.findings.length > 0 && `${plural(change.findings.length, "finding")} · `}
                  <time dateTime={change.detectedAt}>{relativeTime(change.detectedAt)}</time>
                </p>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
