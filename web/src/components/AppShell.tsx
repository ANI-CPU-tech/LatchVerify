import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { PixelLandscape, StarrySky } from "../art/PixelLandscape";
import { useData } from "../lib/data";
import { useTheme } from "../lib/theme";
import { sceneFor } from "../lib/themes";
import { NAV_OPEN_DELAY_MS, navKeyTarget } from "../lib/nav";
import { href, type Page } from "../lib/router";
import { FlaskIcon, GitIcon, TerminalIcon, HomeIcon, LogIcon, QueueIcon, RefreshIcon, ServerIcon, SettingsIcon, ToolCheckIcon } from "./icons";
import { BannerPlane, useBannerPlane } from "./BannerPlane";
import { ShortcutHelp } from "./ShortcutHelp";
import { ThemeSwatches } from "./ThemeSwatches";
import { StatusDot, buttonClass } from "./ui";

/** The sections. `devOnly` ones show only in development mode (GET /api/info). */
export const NAV: Array<{ page: Exclude<Page, "not-found">; label: string; icon: ReactNode; href: string; devOnly?: true }> = [
  { page: "overview", label: "Overview", icon: <HomeIcon />, href: href({ page: "overview" }) },
  { page: "servers", label: "MCP Servers", icon: <ServerIcon />, href: href({ page: "servers" }) },
  { page: "review", label: "Review Queue", icon: <QueueIcon />, href: href({ page: "review", id: null }) },
  { page: "tools", label: "Approved Tools", icon: <ToolCheckIcon />, href: href({ page: "tools", server: null }) },
  { page: "audit", label: "Audit Log", icon: <LogIcon />, href: href({ page: "audit" }) },
  { page: "ci", label: "Git & CI", icon: <GitIcon />, href: href({ page: "ci" }) },
  { page: "simulation", label: "Simulation", icon: <FlaskIcon />, href: href({ page: "simulation" }), devOnly: true },
  { page: "devtools", label: "Dev Tools", icon: <TerminalIcon />, href: href({ page: "devtools" }), devOnly: true },
  { page: "settings", label: "Settings", icon: <SettingsIcon />, href: href({ page: "settings" }) },
];

const API_STATUS = {
  checking: { tone: "neutral", label: "Checking API", detail: "Contacting the review API" },
  connected: { tone: "success", label: "API connected", detail: "Reading latch.lock and .latch/ on this machine" },
  unreachable: { tone: "destructive", label: "API unreachable", detail: `Start it with ${import.meta.env.MODE === "development" ? "pnpm ui" : "latch review --ui"}` },
} as const;

/**
 * Count for the Review Queue nav item; destructive when a tier-3 change is waiting, with a ping
 * around it to draw the eye. It bumps when the count changes.
 */
function QueueCount() {
  const { pending } = useData();
  if (pending.status !== "ready" || pending.data.length === 0) return null;
  const count = pending.data.length;
  const highRisk = pending.data.some((item) => item.change.tier === 3);
  return (
    <span className="relative ml-auto flex">
      {highRisk && <span aria-hidden="true" className="absolute inset-0 rounded-sm bg-destructive opacity-60 motion-safe:animate-ping" />}
      <span
        key={count}
        className={`relative rounded-sm px-1.5 ring-1 ring-card font-mono text-xs motion-safe:animate-[nav-pop_0.4s_ease-out] ${highRisk ? "bg-destructive text-destructive-foreground" : "bg-muted text-foreground"}`}
        aria-label={`${count} pending`}
      >
        {count}
      </span>
    </span>
  );
}

/** Where the active link sits inside the nav, for the sliding highlight. */
type Box = { x: number; y: number; width: number; height: number };

/**
 * The section links. One highlight sits behind the active link and slides to the next one on
 * navigation; it is measured from the DOM, so it follows wrapping, zoom and font changes.
 * From a focused link, the arrow keys along the list (Home and End too) move focus to another
 * link at once and open its section when the keys pause (NAV_OPEN_DELAY_MS).
 */
function NavLinks({ current, layout }: { current: Page; layout: "sidebar" | "strip" }) {
  const { dev } = useData();
  const items = NAV.filter((item) => dev || !item.devOnly);
  const wrapper = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Box | null>(null);

  useLayoutEffect(() => {
    const root = wrapper.current;
    if (!root) return;
    const measure = () => {
      const link = root.querySelector<HTMLElement>('[aria-current="page"]');
      // Offsets of the <li>, not the link: while the entrance animation transforms an <li>, it
      // becomes the link's offset parent and the link's own offsets read as zero.
      const item = link?.parentElement;
      setBox(link && item ? { x: item.offsetLeft, y: item.offsetTop, width: link.offsetWidth, height: link.offsetHeight } : null);
    };
    measure();
    // The phone strip scrolls sideways: bring the active link into view.
    const link = root.querySelector<HTMLElement>('[aria-current="page"]');
    if (layout === "strip" && link) {
      const smooth = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      link.scrollIntoView({ block: "nearest", inline: "center", behavior: smooth ? "smooth" : "auto" });
    }
    // Watch every link too: when one grows (the queue count arriving), the links after it move
    // while the wrapper keeps its size.
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    for (const anchor of root.querySelectorAll("a")) observer.observe(anchor);
    return () => observer.disconnect();
  }, [current, layout, items.length]);

  const opening = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(opening.current), []);

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const links = [...event.currentTarget.querySelectorAll<HTMLAnchorElement>("a[href]")];
    const next = navKeyTarget(event.key, links.indexOf(event.target as HTMLAnchorElement), links.length, layout);
    if (next === null || !links.includes(event.target as HTMLAnchorElement)) return;
    event.preventDefault();
    const target = links[next]!;
    target.focus();
    window.clearTimeout(opening.current);
    opening.current = window.setTimeout(() => target.click(), NAV_OPEN_DELAY_MS);
  };

  return (
    <div ref={wrapper} className="relative">
      {box && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 rounded-md bg-primary shadow-card transition-[transform,width,height] duration-300 ease-out motion-reduce:transition-none motion-safe:animate-[nav-fade_0.5s_ease-out_both]"
          style={{ transform: `translate(${box.x}px, ${box.y}px)`, width: box.width, height: box.height }}
        />
      )}
      <ul className={layout === "sidebar" ? "space-y-1" : "flex gap-1"} onKeyDown={onKeyDown}>
        {items.map((item, i) => {
          const active = item.page === current;
          return (
            // Links arrive one after another on first load; keys are stable, so navigation does not replay it.
            <li key={item.page} className="motion-safe:animate-[nav-enter_0.45s_ease-out_both]" style={{ animationDelay: `${i * 45}ms` }}>
              <a
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`group relative flex items-center gap-2.5 whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium transition-[color,background-color,transform] duration-300 motion-safe:active:scale-[0.97] ${
                  active ? `text-primary-foreground ${box ? "" : "bg-primary"}` : "text-sidebar-foreground hover:bg-muted"
                }`}
              >
                {/* Keyed on active, so the icon pops when its section opens; it nudges on hover. */}
                <span
                  key={active ? "active" : "idle"}
                  className={`text-base transition-[color,transform] duration-200 ${
                    active ? "motion-safe:animate-[nav-pop_0.4s_ease-out]" : "text-muted-foreground motion-safe:group-hover:translate-x-0.5 motion-safe:group-hover:scale-110 group-hover:text-foreground"
                  }`}
                >
                  {item.icon}
                </span>
                {item.label}
                {item.page === "review" && <QueueCount />}
              </a>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function AppShell({ current, children }: { current: Page; children: ReactNode }) {
  const { api, busy, reload } = useData();
  const { theme } = useTheme();
  const scene = sceneFor(theme);
  const plane = useBannerPlane(theme === "foss");
  const status = API_STATUS[api];
  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main"
        // Focus instead of navigating: the hash is the router's (lib/router.ts).
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main")?.focus();
        }}
        className="sr-only rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50">
        Skip to content
      </a>
      <header className="sticky top-0 z-20 border-b bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/80">
        <div className="flex h-14 items-center gap-3 px-4">
          <a href={href({ page: "overview" })} className="flex items-center gap-2 rounded-sm">
            {/*
              The favicon, a pixel-art padlock, kept crisp. Its outline is near-black, so a 1px glow
              in the theme's foreground keeps the shackle visible on dark headers.
            */}
            <img
              src="/favicon.svg"
              alt=""
              width={24}
              height={24}
              onClick={plane.tap}
              className="h-6 w-6 [filter:drop-shadow(0_0_1px_hsl(var(--foreground)/0.7))] [image-rendering:pixelated]"
            />
            <span className="font-display text-lg font-bold tracking-tight">LatchVerify</span>
          </a>
          <span className="hidden border-l pl-3 font-mono text-xs uppercase tracking-widest text-muted-foreground sm:inline">MCP security proxy</span>
          <div className="ml-auto flex items-center gap-2">
            <span role="status" title={status.detail} className="flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs">
              {/* A slow ring while connected, a blink while checking; nothing moves when unreachable. */}
              <span className={`relative flex ${api === "checking" ? "motion-safe:animate-pulse" : ""}`}>
                {api === "connected" && (
                  <span aria-hidden="true" className="absolute inset-0 hidden rounded-full bg-success opacity-50 motion-safe:block motion-safe:animate-[ping_2.4s_cubic-bezier(0,0,0.2,1)_infinite]" />
                )}
                <StatusDot tone={status.tone} />
              </span>
              <span className="hidden sm:inline">{status.label}</span>
              <span className="sr-only sm:hidden">{status.label}</span>
            </span>
            <button type="button" onClick={reload} disabled={busy} className={`${buttonClass("secondary", "sm")} max-sm:h-8 max-sm:w-9 max-sm:justify-center`} aria-label="Refresh data">
              <RefreshIcon className={busy ? "motion-safe:animate-spin" : undefined} />
              <span className="hidden sm:inline">{busy ? "Loading" : "Refresh"}</span>
            </button>
            <ShortcutHelp />
          </div>
        </div>
        <nav aria-label="Sections" className="overflow-x-auto border-t px-2 py-1.5 [scrollbar-width:none] md:hidden">
          <NavLinks current={current} layout="strip" />
        </nav>
      </header>

      <BannerPlane flight={plane.flight} />

      <div className="flex flex-1">
        <aside className="hidden w-56 shrink-0 border-r bg-sidebar md:block">
          <div className="sticky top-14 flex h-[calc(100vh-3.5rem)] flex-col justify-between gap-6 overflow-y-auto p-3">
            <nav aria-label="Sections">
              <NavLinks current={current} layout="sidebar" />
            </nav>
            <div className="space-y-2 px-2 pb-2">
              <p className="text-xs text-muted-foreground">Theme</p>
              <ThemeSwatches />
            </div>
          </div>
        </aside>
        <main id="main" tabIndex={-1} className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-6xl space-y-6">{children}</div>
        </main>
      </div>
      {/*
        Backdrop behind the content column (the sidebar stays plain): the landscape at full width,
        its sky stretched up to the top as a gradient, starry at night. Fixed, so content scrolls
        over it.
      */}
      <div className="pointer-events-none fixed inset-0 top-14 -z-10 flex flex-col justify-end bg-gradient-to-b from-art-sky to-art-horizon md:left-56">
        {/* Stars thin out toward the top, where page headings sit on the sky without a card. */}
        {scene.time === "night" && <StarrySky className="block min-h-0 w-full flex-1 [mask-image:linear-gradient(to_bottom,transparent,black_75%)]" />}
        <PixelLandscape time={scene.time} extra={scene.extra} className="block h-auto min-h-40 w-full shrink-0" />
      </div>
    </div>
  );
}
