import { useCallback, useEffect, useRef, useState } from "react";
import { PlaneArt } from "../art/PixelLandscape";
import { EGG_TAPS, EGG_WORD, FLIGHT_MS, STILL_MS, tapped, typed } from "../lib/easterEgg";

/** Listens for the word and the padlock taps while `enabled`. `tap` goes on the padlock; `flight` numbers the crossing under way. */
export function useBannerPlane(enabled: boolean) {
  const [flight, setFlight] = useState(0);
  const flights = useRef(0);
  const taps = useRef<number[]>([]);
  // One plane at a time: calling it again mid-flight changes nothing.
  const launch = useCallback(() => setFlight((current) => current || ++flights.current), []);

  useEffect(() => {
    if (!enabled) return setFlight(0);
    let word = "";
    const onKeyDown = (event: KeyboardEvent) => {
      const inField = event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], [role="combobox"], [role="listbox"]');
      if (inField || event.altKey || event.ctrlKey || event.metaKey) return;
      word = typed(word, event.key);
      if (word === EGG_WORD) launch();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled, launch]);

  useEffect(() => {
    if (flight === 0) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setFlight(0), still ? STILL_MS : FLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [flight]);

  const tap = () => {
    if (!enabled) return;
    taps.current = tapped(taps.current, performance.now());
    if (taps.current.length < EGG_TAPS) return;
    taps.current = [];
    launch();
  };
  return { flight, tap };
}

/** The plane and its banner, low over the bay. It is in front of the page but never in the way: nothing can click it or read it out. */
export function BannerPlane({ flight }: { flight: number }) {
  if (flight === 0) return null;
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 bottom-24 z-30 overflow-hidden py-4">
      <div key={flight} className="banner-plane w-[25.6875rem] max-w-[92vw]">
        <PlaneArt className="block h-auto w-full" />
      </div>
    </div>
  );
}
