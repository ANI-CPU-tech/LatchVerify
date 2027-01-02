import { type PendingChange, type Tier, onlyHidesText } from "@schema/index.js";
import { TIER_INFO } from "../lib/format";
import { Badge } from "./ui";

/** Tier number and name, colored by what the proxy does with it. With `change`, a text that only waits to be read says so. */
export function TierBadge({ tier, change }: { tier: Tier; change?: PendingChange }) {
  if (change && tier < 2 && onlyHidesText(change)) return <Badge tone="info">Text to read</Badge>;
  const info = TIER_INFO[tier];
  return (
    <Badge tone={info.tone} className="font-mono">
      Tier {tier} · {info.label}
    </Badge>
  );
}
