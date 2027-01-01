/** The FOSS Edition theme's hidden extra: typing this word, or tapping the padlock in the header five times, calls the plane. */
export const EGG_WORD = "foss";
export const EGG_TAPS = 5;
/** Taps further apart than this start the count again. */
const TAP_GAP_MS = 800;
/** One crossing; also the length of the plane-cross animation in index.css. */
export const FLIGHT_MS = 16_000;
/** How long it stays, still, for viewers who asked for less motion. */
export const STILL_MS = 5_000;

/** The last letters typed, after one more key. It holds no more than the word needs. */
export const typed = (before: string, key: string): string => (key.length === 1 ? (before + key.toLowerCase()).slice(-EGG_WORD.length) : "");

/** The times of the current run of taps, after one more. */
export const tapped = (before: readonly number[], now: number): number[] => [...(before.length > 0 && now - before[before.length - 1]! <= TAP_GAP_MS ? before : []), now];
