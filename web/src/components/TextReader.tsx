import type { PendingChange } from "@schema/index.js";
import { useState } from "react";
import { approveLowRisk } from "../lib/api";
import { describeError } from "../lib/data";
import { changeName, plural, sentence, textParts, textsToRead } from "../lib/format";
import { buttonClass } from "./ui";

interface Props {
  changes: PendingChange[];
  onApproved: (ids: string[], message: string) => void;
}

/**
 * The texts that wait to be read, per server, each group opened to read it in one go. Approve stands
 * below the last text and covers exactly the ones shown: a change queued meanwhile stays queued.
 */
export function TextReader({ changes, onApproved }: Props) {
  const groups = textsToRead(changes);
  if (groups.length === 0) return null;
  return (
    <section aria-label="Text to read" className="divide-y overflow-hidden rounded-md border bg-card-glass shadow-card backdrop-blur-sm">
      {groups.map((group) => (
        <ServerTexts key={group.serverId} {...group} onApproved={onApproved} />
      ))}
    </section>
  );
}

function ServerTexts({ serverId, changes, onApproved }: { serverId: string } & Props) {
  // The texts as they were when opened: what the person reads must not change under them.
  const [shown, setShown] = useState<PendingChange[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panel = `texts-${serverId}`;

  const approve = async (list: PendingChange[]) => {
    setBusy(true);
    setError(null);
    try {
      const ids = list.map((change) => change.id);
      const result = await approveLowRisk(ids);
      const missed = ids.length - result.approved;
      onApproved(
        ids,
        `Approved ${plural(result.approved, "text")} of ${serverId}. Your AI sees ${result.approved === 1 ? "it" : "them"} within seconds, or in its next chat. Commit latch.lock to share the approval.${missed > 0 ? ` ${missed} changed meanwhile and stay queued.` : ""}`,
      );
    } catch (failure) {
      setError(describeError(failure));
      setBusy(false);
    }
  };

  return (
    <div className="px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0">
          <span className="break-all font-semibold">{serverId}</span>
          <span className="text-muted-foreground"> has {plural(changes.length, "text")} for you to read. Calls work meanwhile.</span>
        </p>
        <button type="button" aria-expanded={shown !== null} aria-controls={panel} className={buttonClass(shown ? "secondary" : "primary", "sm")} onClick={() => setShown(shown ? null : changes)}>
          {shown ? "Close" : changes.length === 1 ? "Read it" : `Read all ${changes.length}`}
        </button>
      </div>
      {shown && (
        <div id={panel} className="mt-3 space-y-3 motion-safe:animate-[ui-rise_0.3s_ease-out]">
          <ol tabIndex={0} aria-label={`What ${serverId} tells the model`} className="max-h-[28rem] space-y-3 overflow-y-auto rounded-md border bg-card p-3">
            {shown.map((change) => (
              <li key={change.id} className="space-y-1">
                <h3 className="break-all font-mono text-xs font-semibold">{changeName(change)}</h3>
                {change.description === undefined && <p className="text-sm text-muted-foreground">No text: only its name and parameters.</p>}
                {textParts(change.description ?? "").map(({ place, text }, index) => (
                  <p key={index} className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
                    {place !== null && <span className="mr-2 break-all font-mono text-xs text-muted-foreground">{place}</span>}
                    {text}
                  </p>
                ))}
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-prose text-xs text-muted-foreground">
              Look for anything that tells the AI to do more than use the tool: read files, keep something from you, or send data elsewhere. Reject a single text from the list below.
            </p>
            <button type="button" className={buttonClass("primary", "sm")} disabled={busy} onClick={() => void approve(shown)}>
              {busy ? "Approving..." : shown.length === 1 ? "Approve it" : `Approve these ${shown.length}`}
            </button>
          </div>
          {error && (
            <p role="alert" className="text-destructive">
              {sentence(error)}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
