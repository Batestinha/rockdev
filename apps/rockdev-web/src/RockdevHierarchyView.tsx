import type { RockdevPlaceV2 } from "@topomare/rockdev-contracts";
import { Empty, Space, Tag, Tree, Typography, type TreeDataNode } from "antd";
import { useMemo } from "react";
import { lifecyclePresentation, placeKindPresentation } from "./presentation-registry.js";

export function RockdevHierarchyView({ places, selectedPlaceId, onSelectPlace }: {
  places: RockdevPlaceV2[];
  selectedPlaceId?: string;
  onSelectPlace: (placeId: string) => void;
}) {
  const tree = useMemo<TreeDataNode[]>(() => {
    const ids = new Set(places.map((place) => place.placeId));
    const children = new Map<string | null, RockdevPlaceV2[]>();
    for (const place of places) {
      const parent = place.parentPlaceId && ids.has(place.parentPlaceId) ? place.parentPlaceId : null;
      const siblings = children.get(parent) ?? [];
      siblings.push(place);
      children.set(parent, siblings);
    }
    const visited = new Set<string>();
    const nodes = (parent: string | null, depth = 0): TreeDataNode[] => {
      if (depth > 32) return [];
      return (children.get(parent) ?? []).slice()
        .sort((a, b) => a.name.localeCompare(b.name) || a.placeId.localeCompare(b.placeId))
        .flatMap((place) => {
          if (visited.has(place.placeId)) return [];
          visited.add(place.placeId);
          return [{ key: place.placeId, title: <Space wrap>
            <Tag>{placeKindPresentation[place.kind].label}</Tag>
            <Typography.Text strong>{place.name}</Typography.Text>
            <Tag color={lifecyclePresentation[place.lifecycle].color}>{lifecyclePresentation[place.lifecycle].label}</Tag>
          </Space>, children: nodes(place.placeId, depth + 1) }];
        });
    };
    return nodes(null);
  }, [places]);
  return tree.length === 0 ? <Empty description="No places match these filters." />
    : <Tree showLine blockNode virtual height={640} treeData={tree}
        selectedKeys={selectedPlaceId ? [selectedPlaceId] : []}
        defaultExpandAll={tree.length < 80}
        onSelect={(keys) => { if (keys[0]) onSelectPlace(String(keys[0])); }} />;
}
