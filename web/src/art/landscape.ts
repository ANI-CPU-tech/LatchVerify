/**
 * Original pixel-art landscape: a sun setting behind snowy peaks, forested hills, a lake that
 * mirrors them and pine shores in front. At night (dark themes) a moon and stars replace the sun.
 * Built from a few shapes and seeded noise, so it is deterministic and stays crisp at any size.
 *
 * Pure data, in named layers painted in order: parts that move (clouds, birds, glints, smoke,
 * stars) get a layer of their own, which index.css animates by its .art-<name> class. The React
 * component (PixelLandscape.tsx) paints each color with a theme token (--art-*), so every theme
 * recolors it without new assets.
 */

export const ART_COLORS = [
  "glow",
  "sun",
  "cloud",
  "haze",
  "far",
  "far-shade",
  "snow",
  "snow-shade",
  "mid",
  "mid-shade",
  "water",
  "near",
  "tree",
  "bird",
] as const;
export type ArtColor = (typeof ART_COLORS)[number];

/** Day shows the setting sun; night, for dark themes, a moon and stars. */
export type ArtTime = "day" | "night";

/** Each theme's special touch, drawn on top of the shared scene. */
export const ART_EXTRAS = ["balloon", "sailboat", "geese", "fireflies", "snowfall", "deer", "coast"] as const;
export type ArtExtra = (typeof ART_EXTRAS)[number];

/** Layers in paint order. A layer that is empty in a scene is left out of it. */
export const ART_LAYERS = [
  "stars-a",
  "stars-b",
  "stars-c",
  "rays",
  "sky",
  "shooting-star",
  "clouds",
  "balloon",
  "geese-a",
  "geese-b",
  "land",
  "glint-a",
  "glint-b",
  "mist",
  "sailboat",
  "canoe",
  "deer-a",
  "deer-b",
  "front",
  "sea",
  "surf-b",
  "coast",
  "window",
  "smoke-a",
  "smoke-b",
  "fireflies-a",
  "fireflies-b",
  "snow-a",
  "snow-b",
  "snow-c",
  "birds-far",
  "birds-a",
  "birds-b",
  "plane-a",
  "plane-b",
  "plane-c",
  "plane-d",
] as const;
export type ArtLayer = (typeof ART_LAYERS)[number];

export interface PixelLayer {
  name: ArtLayer;
  /** Horizontal runs of one color; no two runs of a layer share a pixel. */
  runs: Array<{ x: number; y: number; w: number; color: ArtColor }>;
}

export interface PixelArt {
  width: number;
  height: number;
  layers: PixelLayer[];
}

type Grid = Array<ArtColor | null>;
/** Returns a setter that paints into the named layer. */
type Painter = (name: ArtLayer) => (x: number, y: number, color: ArtColor) => void;

const WIDTH = 512;
const HEIGHT = 96;
/** Near the middle, so narrow screens (which crop the sides) still show it. */
const SUN = { x: 300, y: 50, r: 15 };
/** Above the sun's place, so the peaks keep the same lit and shaded faces at night. */
const MOON = { x: SUN.x, y: 26, r: 9 };
/** Moon craters as [dx, dy, radius] from its center. */
const CRATERS: Array<[number, number, number]> = [[-3, -2, 2.5], [3, 2, 1.8], [-1, 5, 1.5], [4, -4, 1.5]];
/** Water line of the lake: below it is water unless the shore covers it. */
const LAKE = 74;
/** Snow covers the peaks above this row, give or take the noise of the gullies. */
const SNOW_LINE = 35;

/** Peaks as [x, summit y, drop per pixel]; a range's ridge is the lowest envelope of its peaks. */
type Peak = [number, number, number];
/** Hazy range far behind the snowy one, seen only through its valleys. */
const DISTANT: Peak[] = [[60, 34, 0.5], [165, 30, 0.45], [232, 38, 0.5], [340, 40, 0.45], [450, 32, 0.5]];
const FAR: Peak[] = [[30, 30, 0.7], [88, 20, 0.6], [140, 34, 0.75], [196, 24, 0.65], [250, 42, 0.7], [305, 54, 0.5], [360, 38, 0.7], [418, 18, 0.6], [480, 30, 0.7]];
const MID: Peak[] = [[10, 58, 0.35], [70, 50, 0.4], [150, 56, 0.35], [215, 52, 0.4], [400, 54, 0.4], [462, 48, 0.35], [520, 58, 0.4]];
/** Foreground shore as [x, y] points; below the canvas means open water. */
const SHORE: Array<[number, number]> = [[0, 70], [60, 75], [130, 83], [185, 91], [215, 100], [380, 100], [410, 90], [460, 79], [512, 72]];
/** Stratus streaks as [x, y, width]; drawn in front of the sun, behind the peaks. */
const CLOUDS: Array<[number, number, number]> = [[262, 42, 70], [318, 54, 50], [118, 26, 60], [398, 30, 46], [40, 22, 40]];
/** Log cabin on the left shore: left edge and width. */
const CABIN = { x: 144, w: 17 };
/** Jetty from the cabin into the lake: planks from x to x + w on row y. */
const JETTY = { x: 166, w: 46, y: 90 };
/** Rocks in the shallows as [x, width, height], resting on the bottom row. */
const ROCKS: Array<[number, number, number]> = [[222, 7, 3], [231, 4, 2], [362, 6, 3]];
/** Waterline of the canoe's hull, on the edge of the sun's glitter path. */
const CANOE = { x: 284, y: 86 };
const BIRDS: Array<[number, number]> = [[176, 30], [186, 26], [195, 31], [168, 34], [206, 24]];
/** A second flock, far off and tiny. */
const FAR_BIRDS: Array<[number, number]> = [[104, 12], [109, 10], [113, 14], [118, 11]];
/** Wing poses as pixel offsets: raised, level, lowered. Each bird of the flock takes the next. */
const WINGS = [
  [[-2, 0], [2, 0], [-1, 1], [1, 1], [0, 1]],
  [[-2, 0], [-1, 0], [0, 1], [1, 0], [2, 0]],
  [[-2, 1], [-1, 0], [0, 0], [1, 0], [2, 1]],
] as const;

/** 4x4 ordered-dither thresholds, the pixel-art stand-in for a gradient. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const dither = (x: number, y: number, density: number) => BAYER[(y & 3) * 4 + (x & 3)]! < density * 16;

/** Integer hash to [0, 1). */
function hash(n: number, seed: number): number {
  let h = Math.imul(n ^ Math.imul(seed, 0x9e3779b1), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth 1D value noise in [0, 1], four octaves. */
function fbm(x: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  for (let octave = 0; octave < 4; octave++) {
    const f = x * 2 ** octave;
    const i = Math.floor(f);
    const t = (f - i) ** 2 * (3 - 2 * (f - i));
    sum += amp * (hash(i, seed + octave) * (1 - t) + hash(i + 1, seed + octave) * t);
    amp /= 2;
  }
  return sum / 0.9375;
}

const cone = (p: Peak, x: number) => p[1] + Math.abs(x - p[0]) * p[2];

/** Ridge y at column x. */
function ridge(peaks: Peak[], x: number, seed: number, rough: number): number {
  return Math.round(Math.min(...peaks.map((p) => cone(p, x))) + (fbm(x / 6, seed) - 0.5) * rough);
}

/**
 * The peak whose surface a pixel is on: lower peaks stand in front of higher ones, so faces meet
 * along the slopes of the front peaks, not as vertical seams under each valley.
 */
function ownerAt(peaks: Peak[], x: number, y: number): Peak {
  let owner: Peak | undefined;
  let nearest = peaks[0]!;
  for (const p of peaks) {
    if (y >= cone(p, x) && (!owner || p[1] > owner[1])) owner = p;
    if (cone(p, x) < cone(nearest, x)) nearest = p;
  }
  // Ridge noise can lift a pixel above every cone; it then belongs to the one forming the ridge.
  return owner ?? nearest;
}

/**
 * True on the face of a peak turned away from the sun (the crest between faces is dithered),
 * and in the gullies of the sunlit face.
 */
function shaded(peak: Peak, x: number, y: number): boolean {
  const away = peak[0] < SUN.x ? -1 : 1;
  const below = y - peak[1];
  // The crest runs down from the summit toward the sunlit side, wandering a little.
  const crest = peak[0] - away * below * 0.55 + (fbm(y / 3, peak[0]) - 0.5) * 5;
  const d = (x - crest) * away;
  if (d > 1 || (d > -1 && (x + y) % 2 === 0)) return true;
  // Gullies follow the fall line of the face and thin out toward its foot.
  return fbm((x + away * below * 0.6) / 2, peak[0] + 1) > 0.58 + below / 80;
}

function shoreAt(x: number): number {
  for (let i = 1; i < SHORE.length; i++) {
    const [x0, y0] = SHORE[i - 1]!;
    const [x1, y1] = SHORE[i]!;
    if (x <= x1) return Math.round(y0 + ((y1 - y0) * (x - x0)) / (x1 - x0) + (fbm(x / 6, 40) - 0.5) * 4);
  }
  return SHORE[SHORE.length - 1]![1];
}

export function landscape(time: ArtTime = "day", extra: ArtExtra | null = null): PixelArt {
  const night = time === "night";
  const grids = new Map<ArtLayer, Grid>();
  const on: Painter = (name) => {
    if (!grids.has(name)) grids.set(name, new Array(WIDTH * HEIGHT).fill(null));
    const grid = grids.get(name)!;
    return (x: number, y: number, color: ArtColor) => {
      if (x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT) grid[y * WIDTH + x] = color;
    };
  };
  const [sky, clouds, land, front] = [on("sky"), on("clouds"), on("land"), on("front")];
  const landGrid = grids.get("land")!;
  const get = (x: number, y: number) => (x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT ? landGrid[y * WIDTH + x]! : null);

  // The coast is a scene of its own; only the clouds and birds are shared.
  const paint = () => {
    const layers = ART_LAYERS.filter((name) => grids.has(name)).map((name) => toLayer(name, grids.get(name)!, WIDTH, HEIGHT));
    return { width: WIDTH, height: HEIGHT, layers: layers.filter((layer) => layer.runs.length > 0) };
  };
  if (extra === "coast") {
    coast(on);
    drawClouds(clouds);
    drawBirds(on);
    return paint();
  }

  // Stars by night, behind everything else, thicker toward the top; the brightest get a twinkle.
  // Three layers, so they twinkle out of step.
  for (let i = 0; night && i < 160; i++) {
    const star = on((["stars-a", "stars-b", "stars-c"] as const)[i % 3]!);
    const x = Math.floor(hash(i, 100) * WIDTH);
    const y = 2 + Math.floor(hash(i, 101) ** 1.6 * 44);
    const bright = hash(i, 102) > 0.85;
    star(x, y, bright || hash(i, 103) > 0.5 ? "snow" : "snow-shade");
    if (bright && y > 2) for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) star(x + dx, y + dy, "snow-shade");
  }

  // Afterglow low on the horizon, fading with height and distance from the sun.
  for (let y = 36; y < (night ? 0 : LAKE); y++) {
    for (let x = 0; x < WIDTH; x++) {
      const density = Math.max(0, 1 - Math.abs(x - SUN.x) / 190) * Math.min(1, (y - 36) / 34) * 0.55;
      if (dither(x, y, density)) sky(x, y, "glow");
    }
  }

  if (night) {
    // Moon: cratered, a little shaded toward its lower right, with a faint dithered halo.
    for (let y = MOON.y - MOON.r - 6; y <= MOON.y + MOON.r + 6; y++) {
      for (let x = MOON.x - MOON.r - 6; x <= MOON.x + MOON.r + 6; x++) {
        const [dx, dy] = [x - MOON.x, y - MOON.y];
        const d = dx * dx + dy * dy;
        if (d <= MOON.r ** 2) {
          const crater = CRATERS.some(([cx, cy, r]) => (dx - cx) ** 2 + (dy - cy) ** 2 <= r * r);
          const limb = dx + dy > MOON.r && (x + y) % 2 === 0;
          sky(x, y, crater || limb ? "snow-shade" : "snow");
        } else if (dither(x, y, (1 - (Math.sqrt(d) - MOON.r) / 6) * 0.5)) sky(x, y, "snow-shade");
      }
    }
  } else {
    // Sun with a dithered halo. Distances are squared until the halo needs the real one.
    for (let y = SUN.y - SUN.r - 7; y <= SUN.y + SUN.r + 7; y++) {
      for (let x = SUN.x - SUN.r - 7; x <= SUN.x + SUN.r + 7; x++) {
        const d = (x - SUN.x) ** 2 + (y - SUN.y) ** 2;
        if (d <= SUN.r ** 2) sky(x, y, "sun");
        else if (d <= (SUN.r + 1) ** 2 || dither(x, y, 1 - (Math.sqrt(d) - SUN.r) / 7)) sky(x, y, "glow");
      }
    }
  }

  drawClouds(clouds);

  for (let x = 0; x < WIDTH; x++) {
    for (let y = ridge(DISTANT, x, 3, 3); y < LAKE; y++) land(x, y, "haze");
  }

  // Far range: sunlit and shadowed faces, snow above the snow line reaching down the gullies.
  for (let x = 0; x < WIDTH; x++) {
    const top = ridge(FAR, x, 1, 5);
    const snow = SNOW_LINE + (fbm(x / 3, 7) - 0.5) * 16;
    for (let y = top; y < LAKE; y++) {
      const shade = shaded(ownerAt(FAR, x, y), x, y);
      if (y < snow) land(x, y, shade ? "snow-shade" : "snow");
      // Haze lightens the shadows toward the valley floor.
      else land(x, y, shade && !dither(x, y, (y - 58) / 30) ? "far-shade" : "far");
    }
  }

  // Mid range: forested hills, a fringe of distant treetops on the ridge and darker clumps.
  for (let x = 0; x < WIDTH; x++) {
    const top = ridge(MID, x, 2, 3);
    const fringe = hash(x, 11) > 0.85 ? 2 : hash(x, 11) > 0.55 ? 1 : 0;
    for (let y = top - fringe; y < LAKE; y++) {
      const clump = hash(x * 977 + y, 12) > 0.88;
      const at = Math.max(y, top);
      land(x, y, shaded(ownerAt(MID, x, at), x, at) || clump ? "mid-shade" : "mid");
    }
  }

  const [glintA, glintB] = [on("glint-a"), on("glint-b")];
  // Lake: a mirror of the ranges broken by ripples that thicken toward the viewer, and the
  // glitter path of the sun (or the narrower, paler one of the moon).
  for (let y = LAKE; y < HEIGHT; y++) {
    const depth = y - LAKE;
    const shift = Math.round((fbm(y * 0.7, 21) - 0.5) * 6);
    for (let x = 0; x < WIDTH; x++) {
      const ripple = fbm(x / 10, 60 + y) < 0.25 + depth * 0.012;
      const above = ripple ? null : get(x + shift, LAKE - 1 - depth);
      let color: ArtColor = "water";
      if (above === "far" || above === "far-shade") color = "far-shade";
      else if (above === "snow" || above === "snow-shade") color = "snow-shade";
      else if (above === "mid" || above === "mid-shade") color = "mid-shade";
      land(x, y, color);
      // Two glitter patterns for the path of light, so it can shimmer between them.
      const half = night ? 2 + depth * 0.6 : 3 + depth * 1.2;
      const dx = Math.abs(x - SUN.x);
      for (const [glint, seed, row] of [[glintA, 30, 0], [glintB, 130, 1]] as const) {
        if (depth % 2 === row && dx <= half && fbm(x / 3, seed + y) > 0.45) {
          glint(x, y, dx < half * 0.4 ? (night ? "snow" : "glow") : night ? "snow-shade" : "sun");
        }
      }
    }
  }

  // A bright line where the lake meets the far bank, broken by noise and brighter under the light.
  for (let x = 0; x < WIDTH; x++) {
    if (fbm(x / 4, 80) > 0.42) land(x, LAKE, Math.abs(x - SUN.x) >= 60 ? "cloud" : night ? "snow-shade" : "glow");
  }

  // Canoe and paddler in silhouette, a broken reflection under them and a wake behind.
  {
    const { x, y } = CANOE;
    const set = on("canoe");
    for (let dx = -7; dx <= 7; dx++) set(x + dx, y, "tree");
    for (let dx = -5; dx <= 5; dx++) set(x + dx, y + 1, "tree");
    set(x - 8, y - 1, "tree");
    set(x + 8, y - 1, "tree");
    // Seated figure: head, shoulders, body.
    set(x - 1, y - 5, "tree");
    for (let dx = -2; dx <= 0; dx++) set(x + dx, y - 4, "tree");
    for (let dy = -3; dy <= -1; dy++) for (let dx = -2; dx <= 0; dx++) set(x + dx, y + dy, "tree");
    // Paddle across the body, its blade in the water.
    for (let i = 0; i < 8; i++) set(x - 3 + i, y - 6 + i, "tree");
    set(x + 5, y + 2, "tree");
    set(x + 6, y + 2, "tree");
    for (let dy = 2; dy <= 5; dy++) {
      for (let dx = -5 + dy; dx <= 5 - dy; dx++) if ((dx + dy) % 2 === 0) set(x + dx - 1, y + dy, "mid-shade");
    }
    for (let dx = 9; dx <= 22; dx++) {
      if (hash(dx, 90) > 0.4) set(x + dx, y + 1 + Math.floor(dx / 8), "cloud");
    }
  }

  // Shore with grass tufts and dark speckles, then pines on it: taller where the shore rises toward the viewer.
  for (let x = 0; x < WIDTH; x++) {
    const shore = shoreAt(x);
    // Ripples lap at the waterline wherever the shore runs into the lake.
    if (shore > LAKE + 1 && shore < HEIGHT && hash(x, 72) > 0.35) front(x + (x < SUN.x ? 1 : -1), shore - 1, "cloud");
    if (hash(x, 70) > 0.6) front(x, shore - 1, "near");
    for (let y = shore; y < HEIGHT; y++) front(x, y, hash(x * 977 + y, 71) > 0.9 ? "tree" : "near");
  }
  for (let cx = -4; cx < WIDTH + 4; cx += 2 + Math.floor(hash(cx, 50) * 4)) {
    const ground = shoreAt(Math.min(Math.max(cx, 0), WIDTH - 1));
    // A clearing around the cabin.
    if (ground > 93 || (cx > CABIN.x - 3 && cx < CABIN.x + CABIN.w + 2)) continue;
    const h = Math.round(8 + (94 - ground) * 0.55 + hash(cx, 51) * 7);
    const base = ground + 2;
    const lit = cx < SUN.x ? 1 : -1;
    for (let r = 0; r < h - 1; r++) {
      // Each tier of branches flares out, then the next starts narrower; jitter frays the edges.
      const half = Math.floor(r * 0.2 + (r % 4) * 0.35);
      const left = half + (hash(r, cx * 7) > 0.75 ? 1 : 0);
      const right = half + (hash(r, cx * 7 + 1) > 0.75 ? 1 : 0);
      for (let dx = -left; dx <= right; dx++) {
        const edge = dx === (lit > 0 ? right : -left);
        front(cx + dx, base - h + r, edge && half > 0 && r % 2 === 1 ? "near" : "tree");
      }
    }
    front(cx, base - 1, "tree");
  }

  // Cabin in a clearing: sunlit log walls, a lit window, a door, a roof and chimney smoke.
  {
    const { x, w } = CABIN;
    let base = 0;
    for (let dx = 0; dx < w; dx++) base = Math.max(base, shoreAt(x + dx));
    for (let dy = 1; dy <= 7; dy++) {
      for (let dx = 0; dx < w; dx++) front(x + dx, base - dy, dy % 2 === 0 ? "near" : "far-shade");
    }
    const window = on("window");
    for (let dy = 3; dy <= 5; dy++) for (let dx = 3; dx <= 6; dx++) window(x + dx, base - dy, dy === 4 && dx === 4 ? "glow" : "sun");
    for (let dy = 1; dy <= 5; dy++) for (let dx = 10; dx <= 12; dx++) front(x + dx, base - dy, "tree");
    // Shingled roof, its ridge catching the sunset: overhangs the walls, narrows to the top.
    for (let r = 0; r <= 5; r++) {
      for (let dx = -2 + r; dx <= w + 1 - r; dx++) front(x + dx, base - 8 - r, r === 5 ? "far" : r % 2 === 0 ? "tree" : "near");
    }
    const chimney = x + w - 5;
    for (let dy = 11; dy <= 16; dy++) for (let dx = 0; dx <= 1; dx++) front(chimney + dx, base - dy, "tree");
    // Smoke: puffs that grow, thin out and drift away from the sun as they rise. Drawn twice, so
    // one copy can rise and fade while the other takes over.
    for (let n = 0; n < 14; n++) {
      const puff = on(n < 7 ? "smoke-a" : "smoke-b");
      const i = n % 7;
      const px = chimney - i * 2 - Math.round(Math.sin(i) * 1.5);
      const py = base - 19 - i * 3;
      const r = 1 + i * 0.45;
      for (let y = Math.floor(py - r); y <= py + r; y++) {
        for (let x = Math.floor(px - r); x <= px + r; x++) {
          if ((x - px) ** 2 + (y - py) ** 2 <= r * r && dither(x, y, 0.95 - i * 0.12)) puff(x, y, "cloud");
        }
      }
    }
  }

  // Jetty: sunlit planks on posts, the posts mirrored in the water below.
  {
    const { x, w, y } = JETTY;
    for (let dx = 0; dx <= w; dx++) {
      front(x + dx, y, "far");
      front(x + dx, y + 1, "tree");
    }
    for (let dx = 2; dx <= w; dx += 6) {
      for (let dy = 2; dy <= 3; dy++) front(x + dx, y + dy, "tree");
      if (shoreAt(x + dx) > y + 3) for (let dy = 4; dy <= 6; dy += 2) front(x + dx, y + dy, "mid-shade");
    }
  }

  // Rocks: rounded, lit on top, dark below.
  for (const [rx, w, h] of ROCKS) {
    for (let r = 0; r < h; r++) {
      const inset = r === 0 ? 1 : 0;
      for (let dx = inset; dx < w - inset; dx++) front(rx + dx, HEIGHT - h + r, r === 0 ? "far-shade" : "near");
    }
  }

  // Reeds in the shallows off the right shore, some leaning, with seed heads.
  for (let x = 366; x < 400; x += 1 + Math.floor(hash(x, 95) * 3)) {
    if (shoreAt(x) < HEIGHT - 2) continue;
    const h = 3 + Math.floor(hash(x, 96) * 5);
    const lean = hash(x, 97) > 0.6 ? 1 : 0;
    for (let r = 0; r < h; r++) front(x + (r > h / 2 ? lean : 0), HEIGHT - 1 - r, r === h - 1 ? "near" : "tree");
  }

  if (!night) drawBirds(on);

  if (extra) EXTRAS[extra](on, night);
  return paint();
}

/** Clouds: a long streak with shorter ones above and below, frayed ends. */
function drawClouds(clouds: (x: number, y: number, color: ArtColor) => void) {
  for (const [cx, cy, w] of CLOUDS) {
    for (const [dy, from, to] of [[0, 0.25, 0.7], [1, 0, 1], [2, 0.15, 0.55]] as const) {
      const a = cx + Math.round(w * from + hash(cy + dy, cx) * 6);
      const b = cx + Math.round(w * to - hash(cy + dy, cx + 1) * 6);
      for (let x = a; x <= b; x++) clouds(x, cy + dy, "cloud");
    }
  }
}

/** Birds: a flock in two wing poses, shown in turn to flap, and a far one as "v"s. */
function drawBirds(on: Painter) {
  BIRDS.forEach(([bx, by], i) => {
    for (const [layer, pose] of [["birds-a", i], ["birds-b", i + 1]] as const) {
      for (const [dx, dy] of WINGS[pose % WINGS.length]!) on(layer)(bx + dx, by + dy, "bird");
    }
  });
  for (const [bx, by] of FAR_BIRDS) {
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, 1]] as const) on("birds-far")(bx + dx, by + dy, "bird");
  }
}

/** Hot-air balloon drifting high over the right-hand peaks: striped envelope, ropes, basket. */
function balloon(on: Painter) {
  const set = on("balloon");
  const [cx, cy] = [360, 14];
  // Half-widths of the envelope from its crown (cy - 6) down to the neck.
  const halves = [2, 4, 5, 5, 6, 6, 6, 6, 5, 5, 4, 3, 2, 1];
  halves.forEach((half, i) => {
    const dy = i - 6;
    for (let dx = -half; dx <= half; dx++) {
      const highlight = dx === -half + 1 && dy >= -4 && dy <= 0;
      set(cx + dx, cy + dy, highlight ? "snow" : Math.floor((dx + 7) / 2) % 2 ? "sun" : "glow");
    }
  });
  for (const dx of [-2, 2]) for (const dy of [8, 9]) set(cx + dx, cy + dy, "tree");
  for (let dy = 10; dy <= 11; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, "near");
}

/** Sailboat on the open lake right of the canoe: hull, mast, mainsail and jib, a wake behind. */
function sailboat(on: Painter) {
  const set = on("sailboat");
  const [x, y] = [336, 81];
  for (let dx = -6; dx <= 6; dx++) set(x + dx, y, "tree");
  for (let dx = -5; dx <= 4; dx++) set(x + dx, y + 1, "tree");
  set(x + 7, y - 1, "tree");
  for (let dy = 1; dy <= 13; dy++) set(x, y - dy, "tree");
  // Mainsail behind the mast, widest at the boom; a smaller jib before it.
  for (let r = 0; r < 11; r++) {
    const width = Math.round((10 - r) * 0.6) + 1;
    for (let dx = 1; dx <= width; dx++) set(x + dx, y - 2 - r, dx === width && r % 2 ? "snow-shade" : "snow");
  }
  for (let r = 0; r < 8; r++) {
    for (let dx = 1; dx <= Math.round((7 - r) * 0.5); dx++) set(x - dx, y - 2 - r, "snow-shade");
  }
  // Rippled reflection of the sails, and the wake trailing behind.
  for (let dy = 2; dy <= 8; dy++) {
    for (let dx = 1; dx <= Math.max(1, 7 - dy); dx++) if ((dx + dy) % 2 === 0) set(x + dx, y + dy, "snow-shade");
  }
  for (let dx = 8; dx <= 20; dx++) if (hash(dx, 91) > 0.45) set(x - dx, y + 1 + Math.floor(dx / 9), "cloud");
}

/** How far the sun rays reach from the sun's center, and how far either side of straight up (radians). */
const RAY_LENGTH = 150;
const RAY_SPREAD = 1.45;

/** Sun rays fanning up behind the peaks, and a V of geese flying in two wing poses. */
function geese(on: Painter) {
  const rays = on("rays");
  for (let y = 2; y < LAKE; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const [dx, dy] = [x - SUN.x, y - SUN.y];
      const dist = Math.hypot(dx, dy);
      const angle = Math.atan2(dx, -dy);
      if (dist < SUN.r + 4 || dist > RAY_LENGTH || Math.abs(angle) > RAY_SPREAD) continue;
      // Each ray thins out three ways, so none ends on a hard edge: along its length, toward the
      // top of the art (the stretched sky above has no rays), and toward the edges of the fan.
      const along = (1 - dist / RAY_LENGTH) ** 1.5;
      const top = Math.min(1, (y - 2) / 24);
      const side = Math.min(1, (RAY_SPREAD - Math.abs(angle)) / 0.4);
      const phase = angle / 0.16;
      // A hashed threshold rather than the ordered dither: at low density the Bayer grid keeps a
      // regular lattice of dots to the very end, where a random scatter dissolves.
      if (Math.abs(phase - Math.round(phase)) < 0.18 && hash(x * 977 + y, 600) < 0.6 * along * top * side) rays(x, y, "glow");
    }
  }
  // Geese, wider than the small birds: wings raised in one pose, level and dipped in the other.
  const poses = [
    ["geese-a", [[-3, -1], [-2, 0], [-1, 0], [0, 1], [1, 0], [2, 0], [3, -1]]],
    ["geese-b", [[-3, 0], [-2, 0], [-1, 1], [0, 1], [1, 1], [2, 0], [3, 0]]],
  ] as const;
  const [ax, ay] = [226, 18];
  const flock = [[ax, ay], ...[1, 2, 3].flatMap((k) => [[ax + 7 * k, ay - 2 * k], [ax + 7 * k, ay + 2 * k]])];
  for (const [gx, gy] of flock) {
    for (const [layer, pixels] of poses) for (const [dx, dy] of pixels) on(layer)(gx! + dx, gy! + dy, "bird");
  }
}

/** Fireflies among the shore pines, in two sets that blink out of step, and a shooting star. */
function fireflies(on: Painter) {
  for (let i = 0; i < 32; i++) {
    const set = on(i % 2 ? "fireflies-b" : "fireflies-a");
    // Half on the left shore, half on the right; low among the trees.
    const x = i < 16 ? 20 + Math.floor(hash(i, 300) * 125) : 400 + Math.floor(hash(i, 300) * 105);
    const y = shoreAt(x) - 2 - Math.floor(hash(i, 301) * 14);
    set(x, y, "sun");
    if (hash(i, 302) > 0.6) set(x + 1, y, "glow");
  }
  // Shooting star: a bright head with a tail trailing up and to the right, thinning out.
  const star = on("shooting-star");
  for (let i = 0; i < 13; i++) {
    const [x, y] = [150 + i, 8 - Math.floor(i / 2)];
    if (i < 2) star(x, y, "snow");
    else if (i < 7 || i % 2 === 0) star(x, y, "snow-shade");
  }
}

/** Snow falling over the whole scene, in three sets that fall a third of a cycle apart. */
function snowfall(on: Painter) {
  for (let i = 0; i < 180; i++) {
    const set = on((["snow-a", "snow-b", "snow-c"] as const)[i % 3]!);
    const [x, y] = [Math.floor(hash(i, 400) * WIDTH), 2 + Math.floor(hash(i, 401) * (HEIGHT - 3))];
    set(x, y, "snow");
    // A few larger flakes, closer to the viewer.
    if (hash(i, 402) > 0.85) for (const [dx, dy] of [[1, 0], [0, 1], [1, 1]] as const) set(x + dx, y + dy, "snow");
  }
}

/** Mist lying on the lake, and a stag in the shallows that looks up, then drinks. */
function deer(on: Painter) {
  const mist = on("mist");
  for (let y = LAKE - 4; y <= LAKE + 6; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const density = (1 - Math.abs(y - (LAKE + 1)) / 6) * Math.max(0, fbm(x / 24, 500) - 0.35) * 0.9;
      if (dither(x, y, density)) mist(x, y, "cloud");
    }
  }
  // Facing left toward the canoe, hooves in the water at row y.
  const [x, y] = [346, 93];
  const body: Array<[number, number]> = [];
  for (let dx = -3; dx <= 3; dx++) body.push([dx, -5]);
  for (let dy = -7; dy <= -6; dy++) for (let dx = -4; dx <= 4; dx++) body.push([dx, dy]);
  for (const dx of [-3, 3]) for (let dy = -4; dy <= -1; dy++) body.push([dx, dy]);
  for (const dx of [-2, 2]) for (let dy = -4; dy <= -2; dy++) body.push([dx, dy]);
  body.push([5, -8], [5, -7]);
  const headUp: Array<[number, number]> = [
    [-4, -8], [-5, -8], [-5, -9], [-6, -9], [-6, -10], [-7, -10], [-8, -10], [-9, -10], [-6, -11], [-7, -11], [-8, -11],
    [-5, -12], [-6, -12], [-5, -13], [-4, -14], [-6, -14], [-7, -13], [-8, -14],
  ];
  const headDown: Array<[number, number]> = [
    [-4, -7], [-5, -7], [-5, -6], [-6, -6], [-6, -5], [-7, -4], [-7, -3], [-8, -3], [-8, -2], [-9, -2], [-9, -1],
    [-6, -7], [-7, -8], [-8, -8], [-6, -9], [-8, -6], [-9, -7],
  ];
  for (const [layer, head] of [["deer-a", headUp], ["deer-b", headDown]] as const) {
    const set = on(layer);
    for (const [dx, dy] of [...body, ...head]) set(x + dx, y + dy, "tree");
    // A broken reflection under the body.
    for (let dx = -4; dx <= 4; dx++) for (let dy = 1; dy <= 3; dy++) if ((dx + dy) % 2 === 0) set(x + dx, y + dy, "mid-shade");
  }
}

/** A smooth line through [x, y] points, eased so it has no corners. */
function curve(points: ReadonlyArray<readonly [number, number]>, x: number): number {
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1]!;
    const [x1, y1] = points[i]!;
    if (x <= x1) return y0 + (y1 - y0) * (0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, (x - x0) / (x1 - x0)))));
  }
  return points[points.length - 1]![1];
}

/** Where the coast's sea meets the sky. */
const HORIZON = 60;

/**
 * The coast's headlands, far to near: each comes down from the sides to the sea, leaving the bay
 * open under the sun. The far ones are the sand's own tones, the near ones forest in the sea's.
 */
const HEADLANDS: Array<{ line: Array<[number, number]>; foot: number; rough: number; seed: number; color: ArtColor; shade: ArtColor; forest?: boolean }> = [
  { line: [[0, 30], [34, 22], [62, 30], [104, 10], [142, 27], [168, 24], [226, 50], [272, 62]], foot: HORIZON + 1, rough: 9, seed: 831, color: "haze", shade: "far" },
  { line: [[352, 63], [396, 46], [424, 30], [446, 36], [480, 16], [512, 26]], foot: HORIZON + 1, rough: 9, seed: 832, color: "haze", shade: "far" },
  { line: [[0, 24], [26, 32], [58, 46], [92, 34], [126, 44], [176, 57], [222, 63]], foot: HORIZON + 3, rough: 7, seed: 833, color: "far", shade: "far-shade" },
  { line: [[410, 64], [442, 50], [470, 42], [496, 34], [512, 30]], foot: HORIZON + 3, rough: 7, seed: 834, color: "far", shade: "far-shade" },
  { line: [[0, 46], [30, 50], [66, 57], [98, 53], [140, 60], [186, 67]], foot: HORIZON + 14, rough: 4, seed: 835, color: "mid", shade: "mid-shade", forest: true },
  { line: [[436, 67], [466, 58], [492, 52], [512, 46]], foot: HORIZON + 14, rough: 4, seed: 836, color: "mid", shade: "mid-shade", forest: true },
];

/** The top of the sand, in one sweep round the bay; the wave breaks along it. */
const STRAND: Array<[number, number]> = [[0, 66], [70, 71], [150, 74], [236, 88], [300, 83], [350, 80], [404, 86], [456, 76], [512, 69]];

/** A scallop shell: pale ribs fanning out from the hinge. */
const SHELL = ["...ooooo...", ".oowowowoo.", "oowowowowoo", "owoowowoowo", "oowowowowoo", ".oowowowoo.", "..oowowoo..", "...ooooo...", "....ooo....", "...ooooo..."];

/** A coconut palm: a curved trunk and arching fronds whose leaflets hang from the rib. */
function palm(set: (x: number, y: number, color: ArtColor) => void, px: number, ground: number, h: number, lean: number) {
  for (let r = 0; r <= h; r++) {
    const x = px + Math.round(lean * (r / h) ** 2);
    set(x, ground - r, "tree");
    set(x + 1, ground - r, r % 4 === 3 ? "mid-shade" : "tree");
  }
  const [x0, y0] = [px + lean, ground - h];
  for (const [reach, rise, fall] of [[15, 5, 9], [12, 11, 9], [6, 13, 6], [-15, 5, 10], [-12, 11, 10], [-6, 13, 7], [9, 1, 9], [-9, 1, 9]] as const) {
    const steps = Math.abs(reach);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const [x, y] = [x0 + Math.sign(reach) * i, y0 - Math.round(rise * 1.6 * t * (1 - t * 0.4) - (rise * 0.6 + fall) * t * t)];
      const leaf = i < 2 || i === steps ? 0 : Math.round(3 * Math.sin(Math.PI * t) + (i % 2));
      for (let d = 0; d <= leaf; d++) set(x, y + d, d > 1 && i % 2 ? "mid-shade" : "tree");
    }
  }
  for (const [dx, dy] of [[-1, 1], [0, 2], [2, 1]] as const) set(x0 + dx, y0 + dy, "sun");
}

/**
 * The MangaloreFOSS theme's scene, in the colors of the event's poster: the Ghats come down in
 * headlands to a bay with the sun over the Arabian Sea, one broad wave breaks round the beach, and a
 * tiered clock-tower building like the poster's stands on the sand. Original art: no logo is drawn.
 */
function coast(on: Painter) {
  const [sky, land, sea, set] = [on("sky"), on("land"), on("sea"), on("coast")];
  // A large low sun, banded toward the horizon, in a soft halo.
  const [sx, sy, sr] = [SUN.x - 32, 46, 19];
  for (let y = sy - sr - 9; y < HORIZON; y++) {
    for (let x = sx - sr - 9; x <= sx + sr + 9; x++) {
      const d = Math.hypot(x - sx, y - sy);
      if (d <= sr + 0.3) {
        if (![51, 55, 56].includes(y)) sky(x, y, "sun");
      } else if (d <= sr + 8 && dither(x, y, (1 - (d - sr) / 8) * 0.55)) sky(x, y, "glow");
    }
  }
  // Open sea: deeper at the horizon, flecked with light, and the sun's path across it.
  for (let y = HORIZON; y < HEIGHT; y++) {
    const near = y - HORIZON;
    for (let x = 0; x < WIDTH; x++) {
      const fleck = fbm(x / (5 + near * 0.5), 850 + y);
      land(x, y, fleck > 0.68 ? "snow-shade" : near < 3 || fleck < 0.3 ? "mid" : "water");
      const half = 15 - near * 0.25;
      for (const [glint, seed, turn] of [["glint-a", 860, 0], ["glint-b", 960, 1]] as const) {
        if (near % 3 !== 2 && near % 2 === turn && Math.abs(x - sx) < half * (0.5 + 0.7 * hash(y, seed)) && fbm(x / 4, seed + y) > 0.4) on(glint)(x, y, "sun");
      }
    }
  }
  for (const { line, foot, rough, seed, color, shade, forest } of HEADLANDS) {
    for (let x = 0; x < WIDTH; x++) {
      if (x < line[0]![0] || x > line[line.length - 1]![0]) continue;
      const ease = curve(line, x);
      // Rough on the heights, smooth where the land runs out into the sea.
      const wild = Math.min(1, Math.max(0, (66 - ease) / 22));
      const canopy = forest ? Math.round(hash(Math.floor(x / 2), seed) * 2) : 0;
      const crest = Math.round(ease + (fbm(x / 9, seed) - 0.5) * rough * wild) - canopy;
      // It ends at the waterline, a little ragged, with a bright edge where the sea meets it.
      const end = foot + (forest ? 0 : Math.round(fbm(x / 8, seed + 40) * 2));
      if (!forest && crest < end) land(x, end, "snow-shade");
      for (let y = crest; y < end; y++) {
        const d = y - crest;
        // Spurs run down the slopes away from the sun; the forest is dappled instead.
        const away = x < sx ? 1 : -1;
        const spur = fbm((x + away * d * 0.75) / 7, seed + 20) > 0.5;
        land(x, y, forest ? (d > 1 && (hash(x * 977 + y, seed) > 0.62 || d > 9) ? shade : color) : d > 0 && spur ? shade : color);
      }
    }
  }

  // The beach and its wave, from the sand out: wet sand, foam, a pale shallow band, a last ripple.
  for (let x = 0; x < WIDTH; x++) {
    const top = Math.round(curve(STRAND, x) + 1.2 * Math.sin(x / 11));
    const pale = top - 6 - Math.round(1.5 * Math.sin(x / 17 + 1));
    for (let y = pale; y < top; y++) sea(x, y, y >= top - 2 ? "snow" : "snow-shade");
    sea(x, pale - 3, "snow-shade");
    for (let y = top; y < HEIGHT; y++) sea(x, y, y < top + 2 ? "near" : hash(x * 977 + y, 701) > 0.97 ? "haze" : "glow");
    // The wave's reach up the sand, shown in turn.
    for (const dy of [0, 1]) on("surf-b")(x, top + dy, "snow");
  }

  // The building, drawn upward from the sand: pale walls, dark-eaved roofs, lit from the sun's side.
  const [cx, base] = [350, 88];
  const row = (up: number, half: number, color: ArtColor) => {
    for (let dx = -half; dx <= half; dx++) set(cx + dx, base - up, color);
  };
  const walls = (up: number, height: number, half: number) => {
    for (let r = 0; r < height; r++) for (let dx = -half; dx <= half; dx++) set(cx + dx, base - up - r, dx > half - 2 || r === height - 1 ? "snow-shade" : "snow");
    return up + height;
  };
  const roof = (up: number, height: number, half: number) => {
    for (let r = 0; r < height; r++) row(up + r, half - r * 2, r === 0 || r === height - 1 ? "tree" : "mid-shade");
    return up + height;
  };
  const windows = (up: number, height: number, half: number, step: number) => {
    for (let dx = step; dx <= half - 2; dx += step) for (const side of [-1, 1]) for (let r = 0; r < height; r++) set(cx + side * dx, base - up - r, "mid-shade");
  };
  let up = walls(0, 8, 34);
  windows(2, 4, 34, 4);
  up = roof(up, 4, 37);
  walls(up, 6, 23);
  windows(up + 1, 3, 23, 3);
  up = roof(up + 6, 4, 26);
  const clock = base - up - 7;
  up = walls(up, 15, 6);
  for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) if (dx * dx + dy * dy <= 14) set(cx + dx, clock - dy, dx * dx + dy * dy <= 6 ? "snow-shade" : "tree");
  for (const [dx, dy] of [[0, 0], [0, 1], [0, 2], [1, 0]] as const) set(cx + dx, clock - dy, "tree");
  up = roof(up, 4, 9);
  walls(up, 3, 3);
  for (const dx of [-1, 1]) set(cx + dx, base - up - 1, "mid-shade");
  up = roof(up + 3, 3, 5);
  for (let r = 0; r < 3; r++) set(cx, base - up - r, "tree");
  // The entrance: a gabled porch in front of the lower roof.
  for (let r = 0; r < 8; r++) for (let dx = -6; dx <= 6; dx++) set(cx + dx, base - r, r < 6 && Math.abs(dx) % 4 < 2 ? "mid-shade" : "snow");
  for (let r = 0; r < 6; r++) for (let dx = -8 + r; dx <= 8 - r; dx++) set(cx + dx, base - 8 - r, Math.abs(dx) >= 7 - r ? "tree" : "snow-shade");
  for (let dx = -36; dx <= 38; dx++) set(cx + dx, base + 1, "near");

  palm(set, 176, 90, 40, 12);
  palm(set, 160, 88, 28, -8);
  palm(set, 409, 93, 34, 9);
  for (const [x, y] of [[96, 82], [206, 85], [446, 83]] as const) {
    SHELL.forEach((line, dy) => [...line].forEach((c, dx) => c !== "." && set(x + dx, y + dy, c === "o" ? "sun" : "cloud")));
    for (let dx = 3; dx <= 9; dx++) set(x + dx, y + SHELL.length, "near");
  }

  // A fishing boat out in the bay, under a small lateen sail.
  const boat = on("canoe");
  const [bx, by] = [236, 68];
  for (let dx = -7; dx <= 7; dx++) boat(bx + dx, by, "tree");
  for (let dx = -5; dx <= 5; dx++) boat(bx + dx, by + 1, "tree");
  for (const dx of [-8, 8]) boat(bx + dx, by - 1, "tree");
  for (let r = 1; r <= 12; r++) {
    boat(bx, by - r, "tree");
    for (let dx = 1; dx <= Math.round((12 - r) * 0.6); dx++) boat(bx + dx, by - r, "snow");
  }
}

const EXTRAS: Record<ArtExtra, (on: Painter, night: boolean) => void> = { balloon, sailboat, geese, fireflies, snowfall, deer, coast };

/** A grid of pixels as horizontal runs of one color. */
function toLayer(name: ArtLayer, grid: Grid, width: number, height: number): PixelLayer {
  const runs: PixelLayer["runs"] = [];
  for (let y = 0; y < height; y++) {
    let x = 0;
    while (x < width) {
      const color = grid[y * width + x];
      let end = x + 1;
      while (end < width && grid[y * width + end] === color) end++;
      if (color) runs.push({ x, y, w: end - x, color });
      x = end;
    }
  }
  return { name, runs };
}

/**
 * Stars for the night sky stretched above the landscape: as wide as it and at the same pixel
 * scale, so the field meets the landscape's own stars without a seam.
 */
export function starrySky(): PixelArt {
  const height = 256;
  const names = ["stars-a", "stars-b", "stars-c"] as const;
  const grids: Grid[] = names.map(() => new Array(WIDTH * height).fill(null));
  for (let i = 0; i < 640; i++) {
    const grid = grids[i % 3]!;
    const x = Math.floor(hash(i, 200) * WIDTH);
    const y = Math.floor(hash(i, 201) * height);
    if (grid[y * WIDTH + x]) continue;
    const bright = hash(i, 202) > 0.9;
    grid[y * WIDTH + x] = bright || hash(i, 203) > 0.5 ? "snow" : "snow-shade";
    if (!bright) continue;
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      const [px, py] = [x + dx, y + dy];
      if (px >= 0 && px < WIDTH && py >= 0 && py < height && !grid[py * WIDTH + px]) grid[py * WIDTH + px] = "snow-shade";
    }
  }
  return { width: WIDTH, height, layers: names.map((name, i) => toLayer(name, grids[i]!, WIDTH, height)) };
}

/** Capitals for the plane's banner, five pixels by seven. */
const LETTERS: Record<string, string[]> = {
  M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  N: ["#...#", "##..#", "##..#", "#.#.#", "#..##", "#..##", "#...#"],
  G: [".####", "#....", "#....", "#.###", "#...#", "#...#", ".###."],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  F: ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
  S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
};
export const BANNER_TEXT = "MANGALORE FOSS";
/** Where its first letter starts, clear of the swallowtail. */
export const BANNER_LEFT = 9;

/** A biplane flying right: t outline, w white body, a aqua wings, o coral stripe and the pilot's scarf, p face. */
const PLANE = [
  "...........tttttttttttttt.......",
  "...........taaaaaaaaaaaat.......",
  "...........tttttttttttttt.......",
  "ttt..........t...ttt...t........",
  "twat.........t.ootttt..t........",
  "twwat........t..ootpt..t...ttt..",
  "twwwattttttttttttttttttttttwwwt.",
  "tawwwwwwwwwwwwwwwwwwwwwwwwtwwwwt",
  "toooooooooooooooooooooooootoooot",
  "tttwwwwwwwwwwwwwwwwwwwwwwwtwwwwt",
  "..ttttwwwtttttttttttttttwwtwwtt.",
  "......tttttaaaaaaaaaaaaattttt...",
  "..........ttttttttttttttt.......",
  "............t........t..........",
  "...........ttt......ttt.........",
  "..........ttwtt....ttwtt........",
  "...........ttt......ttt.........",
];
const PLANE_COLORS: Record<string, ArtColor> = { t: "tree", w: "snow", a: "mid", o: "sun", p: "cloud" };
/** The frames the banner ripples through, and how far the propeller reaches in each. */
const PLANE_FRAMES = [["plane-a", 6], ["plane-b", 3], ["plane-c", 1], ["plane-d", 4]] as const;

/** The hidden plane towing BANNER_TEXT: the banner ripples, more toward its free end, and the propeller turns. */
export function bannerPlane(): PixelArt {
  const length = BANNER_TEXT.length * 6 + BANNER_LEFT + 2;
  const rope = 9;
  const [width, height, tall] = [length + rope + PLANE[0]!.length + 1, 19, 13];
  const layers = PLANE_FRAMES.map(([name, reach], f) => {
    const grid: Grid = new Array(width * height).fill(null);
    const set = (x: number, y: number, color: ArtColor) => {
      if (x >= 0 && x < width && y >= 0 && y < height) grid[y * width + x] = color;
    };
    const middle = (tall - 1) / 2;
    for (let x = 0; x < length; x++) {
      // Each letter moves as a whole, so the text stays legible.
      const cell = Math.floor((x - BANNER_LEFT + 1) / 6);
      const dy = 3 + Math.round(1.9 * (1 - (cell * 6) / length) * Math.sin(cell * 0.55 + (f * Math.PI) / 2));
      for (let y = 0; y < tall; y++) {
        const cut = middle - Math.abs(y - middle);
        if (x < cut) continue;
        const letter = LETTERS[BANNER_TEXT[Math.floor((x - BANNER_LEFT) / 6)] ?? ""];
        const ink = letter?.[y - 3]?.[(x - BANNER_LEFT) % 6] === "#";
        const edge = y === 0 || y === tall - 1 || x === length - 1 || x === cut;
        set(x, y + dy, ink || edge ? "tree" : y === 1 || y === tall - 2 ? "sun" : "snow");
      }
    }
    // Two lines from the banner's corners meet at the plane's tail.
    for (let i = 0; i < rope; i++) for (const side of [-1, 1]) set(length + i, 9 + Math.round(side * 4 * (1 - i / (rope - 1))), "tree");
    PLANE.forEach((line, y) => [...line].forEach((c, x) => c !== "." && set(length + rope + x, y + 1, PLANE_COLORS[c]!)));
    for (let dy = -reach; dy <= reach; dy++) set(width - 1, 9 + dy, "tree");
    return toLayer(name, grid, width, height);
  });
  return { width, height, layers };
}
