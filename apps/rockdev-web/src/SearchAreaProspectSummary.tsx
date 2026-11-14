import { Typography } from "antd";
import type { SearchAreaProspect } from "@topomare/rockdev-contracts";
import { PlaceArtworkSymbol } from "./PlaceArtworkSymbol.js";
import { placeArtwork, placeArtworkPresentation } from "./place-artwork.js";
import { useLanguage } from "./language.js";

/** Saved search areas state what they search for (boulders or cliffs: the artwork and its label), their origin, and
 * the boulders found inside them. */
export function SearchAreaProspectSummary({ prospect,consumption }: { prospect: SearchAreaProspect | undefined;consumption?:{outcome:string}|undefined }) {
  const { t } = useLanguage();
  const artwork = placeArtwork({ kind: "SEARCH_AREA", prospect })!;
  return <Typography.Paragraph className="search-area-prospect">
    <span className="legend-row"><PlaceArtworkSymbol artwork={artwork} busted={consumption?.outcome==='BUSTED'}/>{t(placeArtworkPresentation[artwork].label)}</span>
    {t(prospect?.origin === "CANDIDATE" ? "Saved from an opportunity." : "Marked by hand.")}{" "}
    {consumption?<strong>{t(consumption.outcome==='SUCCEEDED'?'Successfully consumed':'Busted · consumed negatively')}</strong>:null}
    {t("{value1} boulders found inside so far.", { value1: prospect?.foundBoulders ?? 0 })}
  </Typography.Paragraph>;
}
