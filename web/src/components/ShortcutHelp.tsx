import { useEffect, useRef } from "react";
import { shortcutOf } from "../lib/shortcutEvent";
import { SHORTCUT_HELP } from "../lib/shortcuts";
import { buttonClass } from "./ui";

/**
 * The header's "?" button and the help it opens, plus the two shortcuts that work on every page:
 * "/" puts the cursor in the page's search box, "?" opens this help. The dialog is the browser's
 * own, so Esc, focus and the backdrop behave as people expect.
 */
export function ShortcutHelp() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = shortcutOf(event);
      if (shortcut === "help") {
        event.preventDefault();
        dialog.current?.showModal();
      }
      if (shortcut === "search") {
        const box = document.querySelector<HTMLInputElement>('#main input[type="search"]');
        if (!box) return;
        event.preventDefault();
        box.focus();
        box.select();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <>
      <button type="button" className={`${buttonClass("secondary", "sm")} hidden md:inline-flex`} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" onClick={() => dialog.current?.showModal()}>
        ?
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="shortcut-title"
        // A click on the dialog itself, not its content, is a click on the backdrop.
        onClick={(event) => event.target === event.currentTarget && event.currentTarget.close()}
        className="w-[min(28rem,calc(100vw-2rem))] rounded-lg border bg-card p-0 text-card-foreground shadow-card backdrop:bg-black/50 motion-safe:open:animate-[ui-rise_0.2s_ease-out]"
      >
        <div className="space-y-4 p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 id="shortcut-title" className="font-display text-base font-bold">
              Keyboard shortcuts
            </h2>
            <button type="button" className={buttonClass("ghost", "sm")} onClick={() => dialog.current?.close()}>
              Close
            </button>
          </div>
          <dl className="space-y-2.5 text-sm">
            {SHORTCUT_HELP.map(({ keys, does }) => (
              <div key={does} className="flex items-center gap-3">
                <dt className="flex w-16 shrink-0 gap-1">
                  {keys.map((key) => (
                    <kbd key={key} className="rounded-sm border bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                      {key}
                    </kbd>
                  ))}
                </dt>
                <dd className="text-muted-foreground">{does}</dd>
              </div>
            ))}
          </dl>
        </div>
      </dialog>
    </>
  );
}
