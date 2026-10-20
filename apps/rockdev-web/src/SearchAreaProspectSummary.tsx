import { Typography } from "antd";
import type { SearchAreaProspect } from "@topomare/rockdev-contracts";
import { PlaceArtworkSymbol } from "./PlaceArtworkSymbol.js";
import { placeArtwork, placeArtworkPresentation } from "./place-artwork.js";
import { useLanguage } from "./language.js";

/** Saved search areas state their origin and the boulders found inside them. */
export function SearchAreaProspectSummary({ prospect }: { prospect: SearchAreaProspect | undefined }) {
  const { t } = useLanguage();
  const artwork = placeArtwork({ kind: "SEARCH_AREA", prospect })!;
  return <Typography.Paragraph className="search-area-prospect">
    <span className="legend-row"><PlaceArtworkSymbol artwork={artwork} size={24}/>{t(placeArtworkPresentation[artwork].label)}</span>
    {t(prospect?.origin === "CANDIDATE" ? "Saved from a search-area candidate." : "Drawn by hand; not a candidate.")}{" "}
    {t("{value1} boulders found inside so far.", { value1: prospect?.foundBoulders ?? 0 })}
  </Typography.Paragraph>;
}
