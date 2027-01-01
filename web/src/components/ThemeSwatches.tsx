import { useTheme } from "../lib/theme";
import { THEMES } from "../lib/themes";

/** One small button per theme, drawn with that theme's own sky and main color (data-theme scopes the tokens). */
export function ThemeSwatches() {
  const { theme, setPreference } = useTheme();
  return (
    <div role="group" aria-label="Theme" className="flex flex-wrap gap-1.5">
      {THEMES.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          title={label}
          aria-label={`${label} theme`}
          aria-pressed={theme === id}
          onClick={() => setPreference(id)}
          className={`h-5 w-5 overflow-hidden rounded-full border transition-transform motion-safe:hover:scale-110 motion-safe:active:scale-95 ${theme === id ? "ring-2 ring-ring ring-offset-1 ring-offset-sidebar" : ""}`}
        >
          <span data-theme={id} className="flex h-full w-full flex-col">
            <span className="flex-1 bg-gradient-to-b from-art-sky to-art-horizon" />
            <span className="h-1/2 bg-primary" />
          </span>
        </button>
      ))}
    </div>
  );
}
