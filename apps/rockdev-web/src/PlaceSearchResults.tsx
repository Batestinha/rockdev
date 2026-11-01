import {GeographicResults,isCoordinateEntry,type GeographicEntry} from '@topomare/rockexplorer';
import {AccessibleTag} from './AccessibleTag.js';
import {placeProspect} from './place-artwork.js';
import {PlaceSymbol} from "./PlaceSymbol.js";
import type {
  GeographicSearchEntry,PlaceCharacteristicFilter,RockdevPlaceBrowseEntry,RockdevPlaceKind,RockdevPlaceLifecycle,
  RockdevPlaceV5,RockdevSearchQueryV6,RockdevSearchResponseV6,
} from "@topomare/rockdev-contracts";
import { Alert, Button, List, Segmented, Space, Tag, Typography } from "antd";
import { MapPin, Mountain } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { loadOfflineSearch, loadSearch } from "./search-api.js";
import { lifecyclePresentation, placeKindPresentation } from "./presentation-registry.js";
import {CharacteristicTags} from "@topomare/rockexplorer";
import {useLanguage} from "./language.js";

import {savedGeographyProfile} from './geography-profile.js';
const EMPTY_CHARACTERISTIC_FILTERS:PlaceCharacteristicFilter[]=[];
/** A typed coordinate as a Rockdev geographic entry: no source snapshot or
 * territory, so it is never mistaken for an OpenStreetMap feature. */
export function coordinateSearchEntry(entry:GeographicEntry):GeographicSearchEntry{
  return {origin:"GEOGRAPHIC",featureId:entry.featureId,name:entry.name,aliases:[],category:entry.category,locality:null,localityRelation:"UNKNOWN",
    territory:"coordinates",location:entry.location,bounds:null,sourceSnapshotId:"coordinates",importance:1};
}
export function geographicResultContext(entry: GeographicSearchEntry, t:(english:string)=>string=(value)=>value): string {
  if(isCoordinateEntry(entry))return t("Typed coordinates · latitude, longitude");
  return [t(entry.category.replaceAll("_", " ").toLowerCase()), entry.locality
    ? (entry.localityRelation === "NEAR" ? `${t("near")} ` : "") + entry.locality : undefined, t(savedGeographyProfile()?.regions.find(r=>r.id===entry.territory)?.label??entry.territory)].filter(Boolean).join(" · ");
}

export function PlaceSearchResults({ q, kind, lifecycle, includeArchived, includeBusted=false, online, offlinePlaces, refreshVersion,
  onSelectPlace, onSelectGeographic, ancestorPlaceId, description, limit = 25, initialScope, proximity,
  characteristicFilters=EMPTY_CHARACTERISTIC_FILTERS,
  geographicOnly=false,
}: {
  q: string; kind: RockdevPlaceKind | undefined; lifecycle: RockdevPlaceLifecycle | undefined; includeArchived: boolean;
  includeBusted?:boolean;
  online:boolean;offlinePlaces:RockdevPlaceV5[]|undefined;refreshVersion:number;characteristicFilters?:PlaceCharacteristicFilter[];
  onSelectPlace: (id: string, entry: RockdevPlaceBrowseEntry) => void;
  onSelectGeographic?: (entry: GeographicSearchEntry) => void;
  ancestorPlaceId?: string; description?: string; limit?: number;
  initialScope?:RockdevSearchQueryV6["scope"];proximity?:{longitude:number;latitude:number};
  geographicOnly?:boolean;
}) {
  const {t,tm}=useLanguage();
  const canSearchGeography = !!onSelectGeographic && !ancestorPlaceId;
  const searchId = useId();
  const [scope,setScope]=useState<RockdevSearchQueryV6["scope"]>(initialScope??(canSearchGeography?"ALL":"ROCKDEV"));
  const [result,setResult]=useState<RockdevSearchResponseV6>(),[loading,setLoading]=useState(false),[error,setError]=useState<string>();
  const [rockdevCursors, setRockdevCursors] = useState<(string | undefined)[]>([undefined]);
  const [geographicCursors, setGeographicCursors] = useState<(string | undefined)[]>([undefined]);
  const [revision, setRevision] = useState(0);
  const rockdevCursor = rockdevCursors.at(-1), geographicCursor = geographicCursors.at(-1);
  const actualScope = geographicOnly?"GEOGRAPHIC":canSearchGeography ? scope : "ROCKDEV";
  // Keep one ranking origin while paging or locating a result. Moving the map
  // should not reorder the open results or invalidate their cursor.
  const rankingKey=JSON.stringify([q,kind,lifecycle,includeArchived,includeBusted,characteristicFilters,actualScope,online,refreshVersion,ancestorPlaceId,limit,revision]);
  const ranking = useRef<{key:string;proximity?:{longitude:number;latitude:number}} | undefined>(undefined);
  if (ranking.current?.key !== rankingKey) ranking.current = { key: rankingKey, ...(proximity ? {proximity} : {}) };
  const searchProximity = ranking.current?.proximity;
  useEffect(() => { setRockdevCursors([undefined]); setGeographicCursors([undefined]); },
    [q,kind,lifecycle,includeArchived,includeBusted,characteristicFilters,actualScope,online,refreshVersion,ancestorPlaceId,limit]);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError(undefined); setResult(undefined);
    const timer = setTimeout(() => {
      const query={q,scope:actualScope,kind,lifecycle,includeArchived,includeBusted,ancestorPlaceId,limit,characteristicFilters,
        rockdevCursor, geographicCursor, ...searchProximity };
      const pending = online ? loadSearch(query, controller.signal) : loadOfflineSearch(query, offlinePlaces);
      void pending.then(value => { if (!controller.signal.aborted) setResult(value); })
        .catch(reason => { if (!controller.signal.aborted) { setResult(undefined); setError(reason instanceof Error ? reason.message : "Search is unavailable"); } })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  },[q,kind,lifecycle,includeArchived,includeBusted,characteristicFilters,actualScope,online,offlinePlaces,refreshVersion,ancestorPlaceId,limit,
    rockdevCursor, geographicCursor, revision, searchProximity?.longitude, searchProximity?.latitude]);
  const refresh = () => { setRockdevCursors([undefined]); setGeographicCursors([undefined]); setRevision(value => value + 1); };
  const pagination = (group: "rockdev" | "geographic") => {
    const cursors = group === "rockdev" ? rockdevCursors : geographicCursors;
    const setCursors = group === "rockdev" ? setRockdevCursors : setGeographicCursors;
    const next = result?.[group].nextCursor;
    return <Space><Button disabled={loading || cursors.length === 1} onClick={() => setCursors(values => values.slice(0, -1))}
      aria-label={t("Previous {group} results",{group:t(group)})}>{t("Previous")}</Button>
      <Button disabled={loading || !next} onClick={() => { if (next) setCursors(values => [...values, next]); }}
        aria-label={t("Next {group} results",{group:t(group)})}>{t("Next")}</Button></Space>;
  };
  return <section aria-label={t("Place search results")} style={{ marginBottom: 16 }} aria-busy={loading}>
    {canSearchGeography&&!geographicOnly?<Segmented aria-label={t("Search scope")} value={scope} onChange={value=>setScope(value as RockdevSearchQueryV6["scope"])}
      options={[{ label: t("All"), value: "ALL" }, { label: t("Rockdev"), value: "ROCKDEV" }, { label: t("Places & POIs"), value: "GEOGRAPHIC" }]}/> : null}
    <Typography.Paragraph>{description ?? (online
      ? t("Search Rockdev records and places in the configured area. Select a result to locate it.")
      : t("Search the downloaded field workspace and map regions."))}</Typography.Paragraph>
    {canSearchGeography ? <Typography.Paragraph type="secondary">{t("Kind and state filters apply to Rockdev results.")}</Typography.Paragraph> : null}
    {error ? <Alert type="error" message={tm(error)} action={<Button onClick={refresh}>{t("Refresh search")}</Button>}/> : null}
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: 16 }}>
    {actualScope !== "GEOGRAPHIC" ? <section aria-labelledby={`${searchId}-rockdev-heading`} style={{ minWidth: 0 }}>
      <Typography.Title id={`${searchId}-rockdev-heading`} level={5}><Mountain size={16}/> {t("Rockdev places")}</Typography.Title>
      {result?.rockdev.message ? <Alert type={result.rockdev.state === "UNAVAILABLE" ? "warning" : "info"} message={result.rockdev.message}
        action={result.rockdev.state === "UNAVAILABLE" ? <Button onClick={refresh}>{t("Retry")}</Button> : null}/> : null}
      <List loading={loading} dataSource={result?.rockdev.entries ?? []} style={{ maxHeight: 280, overflowY: "auto" }}
        locale={{ emptyText: result?.rockdev.state === "UNAVAILABLE" ? t("Rockdev search unavailable.") : t("No Rockdev places match.") }}
        renderItem={({ place }) => <List.Item key={place.placeId}>
          <List.Item.Meta title={<Button type="link" onClick={() => onSelectPlace(place.placeId, place)}>{place.name}</Button>}
            description={<Space direction="vertical" size={2}><Typography.Text type="secondary">{place.breadcrumbs.map(parent => parent.name).join(" / ") || t("Region")}</Typography.Text>
              <Space wrap><Tag icon={<Mountain size={12}/>}>{t("Rockdev")}</Tag><PlaceSymbol kind={place.kind} lifecycle={place.lifecycle} prospect={placeProspect(place)} {...(place.featureKind?{featureKind:place.featureKind}:{})}/><Tag>{t(placeKindPresentation[place.kind].label)}</Tag>
                <AccessibleTag color={lifecyclePresentation[place.lifecycle].color}>{t(lifecyclePresentation[place.lifecycle].label)}</AccessibleTag>
                {!place.location ? <Tag>{t("Unlocated")}</Tag> : null}</Space><CharacteristicTags values={place.characteristics}/></Space>}/>
        </List.Item>}/>
      {pagination("rockdev")}
    </section> : null}
    {actualScope !== "ROCKDEV" ? <GeographicResults group={result?{...result.geographic,entries:result.geographic.entries.map(e=>({...e,regionLabel:savedGeographyProfile()?.regions.find(r=>r.id===e.territory)?.label??e.territory}))}:undefined} loading={loading} query={q} onSelect={entry=>onSelectGeographic?.(isCoordinateEntry(entry)?coordinateSearchEntry(entry):entry as GeographicSearchEntry)} onRetry={refresh} footer={pagination('geographic')}/> : null}
    </div>
  </section>;
}
