/** What a key does anywhere in the app: pure, so the rules are tested without a browser. */
export type Shortcut = "search" | "help" | "next" | "previous";

/** The list the help dialog shows. */
export const SHORTCUT_HELP: ReadonlyArray<{ keys: string[]; does: string }> = [
  { keys: ["/"], does: "Search or filter this page" },
  { keys: ["J"], does: "Next change in the Review Queue" },
  { keys: ["K"], does: "Previous change in the Review Queue" },
  { keys: ["↑", "↓"], does: "Move through the sections or the queue, once one has focus" },
  { keys: ["Esc"], does: "Close this help" },
  { keys: ["?"], does: "Show this help" },
];

export interface KeyPress {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  /** The key went to a field that takes text, or a list that searches by letter. */
  typing: boolean;
}

/**
 * The shortcut for a key press, or null. Never while typing or with a modifier (Shift alone is
 * allowed: it makes "?"). Nothing here approves or rejects: a decision always takes a button.
 */
export function shortcutFor(press: KeyPress): Shortcut | null {
  if (press.typing || press.altKey || press.ctrlKey || press.metaKey) return null;
  switch (press.key) {
    case "/":
      return "search";
    case "?":
      return "help";
    case "j":
    case "J":
      return "next";
    case "k":
    case "K":
      return "previous";
    default:
      return null;
  }
}
