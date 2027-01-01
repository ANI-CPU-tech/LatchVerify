import { ART_COLORS, bannerPlane, landscape, starrySky, type ArtColor, type ArtExtra, type ArtTime, type PixelArt } from "./landscape";

type SvgArt = { width: number; height: number; layers: Array<{ name: string; paths: Array<[ArtColor, string]> }> };

/** One path per color per layer, each run a 1px-high rectangle. */
function toSvg(art: PixelArt): SvgArt {
  const layers = art.layers.map((layer) => {
    const d = new Map<ArtColor, string[]>(ART_COLORS.map((color) => [color, []]));
    for (const run of layer.runs) d.get(run.color)!.push(`M${run.x} ${run.y}h${run.w}v1h${-run.w}z`);
    return { name: layer.name, paths: [...d].filter(([, parts]) => parts.length > 0).map(([color, parts]): [ArtColor, string] => [color, parts.join("")]) };
  });
  return { width: art.width, height: art.height, layers };
}

/** Scenes already drawn: switching themes back and forth does not regenerate the art. */
const scenes = new Map<string, SvgArt>();
function scene(key: string, draw: () => PixelArt): SvgArt {
  let art = scenes.get(key);
  if (!art) scenes.set(key, (art = toSvg(draw())));
  return art;
}

/**
 * Pixel art as inline SVG: one <g> per layer, classed .art-<layer> so index.css can animate it,
 * holding one path per color filled from the theme's --art-* tokens, crisp edges at any scale.
 * Decorative: hidden from assistive tech and never clickable. Anchored at the bottom: shown
 * whole at its own aspect ratio, or, in a box of another shape, cropped.
 */
function PixelSvg({ art, className }: { art: SvgArt; className: string }) {
  return (
    <svg
      viewBox={`0 0 ${art.width} ${art.height}`}
      preserveAspectRatio="xMidYMax slice"
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
      className={`pointer-events-none select-none ${className}`}
    >
      {art.layers.map(({ name, paths }) => (
        <g key={name} className={`art-${name}`}>
          {paths.map(([color, d]) => (
            <path key={color} d={d} fill={`hsl(var(--art-${color}))`} />
          ))}
        </g>
      ))}
    </svg>
  );
}

export function PixelLandscape({ time = "day", extra = null, className = "" }: { time?: ArtTime; extra?: ArtExtra | null; className?: string }) {
  return <PixelSvg art={scene(`${time}:${extra}`, () => landscape(time, extra))} className={className} />;
}

/** Stars for the sky above the night landscape; sized like it so the two line up. */
export function StarrySky({ className = "" }: { className?: string }) {
  return <PixelSvg art={scene("stars", starrySky)} className={className} />;
}

/** The FOSS Edition theme's hidden plane and its banner. */
export function PlaneArt({ className = "" }: { className?: string }) {
  return <PixelSvg art={scene("plane", bannerPlane)} className={className} />;
}
