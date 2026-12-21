import { TextLink } from "@topomare/ui";

import { OPENSTREETMAP_COPYRIGHT_URL } from "./map-policy.js";

export function MapAttribution({
  credit,
  attributions,
}: {
  credit?: string;
  attributions?: { text: string; url: string }[];
}) {
  const credits = attributions ?? (credit ? [{ text: credit, url: OPENSTREETMAP_COPYRIGHT_URL }] : []);
  return (
    <span className="map-attribution">
      {credits.map((item, index) => (
        <span key={`${item.url}\0${item.text}`}>
          {index > 0 ? " · " : ""}
          <TextLink href={item.url} target="_blank" rel="noopener noreferrer">
            {item.text}
          </TextLink>
        </span>
      ))}
    </span>
  );
}
