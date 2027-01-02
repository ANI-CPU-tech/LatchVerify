import { PixelLandscape } from "../art/PixelLandscape";
import { overallStatus, plural, type Tone, type protection, uncheckedNotes } from "../lib/format";
import { useTheme } from "../lib/theme";
import { sceneFor } from "../lib/themes";
import { useCountUp } from "../lib/useCountUp";
import { ArrowRightIcon } from "./icons";
import { TONE_TEXT, buttonClass } from "./ui";

/** How many servers run behind latch, as a ring that fills when the numbers arrive. Decorative: the text beside it says the same. */
function Ring({ done, total, tone }: { done: number; total: number; tone: Tone }) {
  const filled = useCountUp(done) ?? 0;
  const length = 2 * Math.PI * 42;
  return (
    <div aria-hidden="true" className="relative h-24 w-24 shrink-0 sm:h-28 sm:w-28">
      <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
        <circle cx="50" cy="50" r="42" fill="none" strokeWidth="9" className="stroke-muted" />
        {filled > 0 && (
          <circle cx="50" cy="50" r="42" fill="none" strokeWidth="9" strokeLinecap="round" stroke="currentColor" strokeDasharray={`${(length * filled) / total} ${length}`} className={TONE_TEXT[tone]} />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-display text-xl font-bold tabular-nums">
          {filled}
          <span className="text-sm text-muted-foreground">/{total}</span>
        </span>
        <span className="text-[0.65rem] text-muted-foreground">protected</span>
      </div>
    </div>
  );
}

/** The Overview's headline: what needs doing now, beside the theme's landscape. The art never sits behind text. */
export function StatusHero({ coverage, ...rest }: Omit<Parameters<typeof overallStatus>[0], "coverage"> & { coverage: ReturnType<typeof protection> | null }) {
  const { theme } = useTheme();
  const status = overallStatus({ coverage, ...rest });
  const ring = coverage && coverage.total > 0 ? coverage : null;
  return (
    <section aria-label="Status" className="relative overflow-hidden rounded-lg border bg-card text-card-foreground shadow-card">
      <div
        aria-hidden="true"
        className="h-24 bg-gradient-to-b from-art-sky to-art-horizon [mask-image:linear-gradient(to_top,transparent,black_45%)] lg:absolute lg:inset-y-0 lg:right-0 lg:h-auto lg:w-[46%] lg:[mask-image:linear-gradient(to_right,transparent,black_45%)]"
      >
        <PixelLandscape {...sceneFor(theme)} className="h-full w-full" />
      </div>
      <div className="flex flex-wrap items-center gap-5 p-5 lg:min-h-48 lg:w-[56%] lg:flex-nowrap lg:p-6">
        {ring && <Ring done={ring.protected} total={ring.total} tone={ring.open.length > 0 ? "warning" : "success"} />}
        <div className="min-w-0 flex-1 basis-56 space-y-2">
          <div role={status.tone === "destructive" ? "alert" : undefined} className="space-y-1">
            <h2 className={`font-display text-xl font-bold leading-tight ${TONE_TEXT[status.tone]}`}>{status.title}</h2>
            <p className="break-words text-sm text-foreground">{status.detail}</p>
          </div>
          {ring && (
            <div className="text-xs text-muted-foreground">
              <p>
                {ring.protected} of {plural(ring.total, "server")} on this machine run behind LatchVerify.
              </p>
              {uncheckedNotes(ring.open).map((note) => (
                <p key={note} className="line-clamp-2" title={note}>
                  {note}
                </p>
              ))}
            </div>
          )}
          {status.action && (
            <a href={status.action.href} className={`${buttonClass(status.tone === "destructive" ? "danger" : "primary")} mt-1`}>
              {status.action.label}
              <ArrowRightIcon />
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
