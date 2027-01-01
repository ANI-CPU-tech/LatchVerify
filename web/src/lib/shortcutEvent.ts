import { shortcutFor, type Shortcut } from "./shortcuts";

/** shortcutFor a browser event, or null when something already handled it or a dialog is open. */
export function shortcutOf(event: KeyboardEvent): Shortcut | null {
  if (event.defaultPrevented || document.querySelector("dialog[open]")) return null;
  const typing = event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], [role="combobox"], [role="listbox"]') !== null;
  return shortcutFor({ key: event.key, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, typing });
}
