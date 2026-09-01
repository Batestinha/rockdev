import type {
  RockdevTrailAccessClass,
  RockdevTrailClass,
  RockdevTrailRoutingEdge,
  RockdevTrailRoutingGraphDocumentV1,
} from "@topomare/rockdev-contracts";

export interface TrailRouteRequest {
  start: [number, number];
  destination: [number, number];
  maximumStartSnapMetres?: number;
  maximumDestinationSnapMetres?: number;
}

export interface TrailRouteResult {
  coordinates: [number, number][];
  trailDistanceMetres: number;
  offTrailDistanceMetres: number;
  warnings: string[];
  edges: Array<Pick<RockdevTrailRoutingEdge, "trailClass" | "accessClass" | "name" | "ref">>;
}

const classMultiplier: Record<RockdevTrailClass, number> = {
  PATH: 1,
  FOOTWAY: 1,
  BRIDLEWAY: 1.05,
  TRACK: 1.1,
  UNPAVED_ROAD: 1.15,
  STEPS: 1.25,
};

const accessMultiplier: Record<RockdevTrailAccessClass, number> = {
  PROHIBITED: Number.POSITIVE_INFINITY,
  PRIVATE: Number.POSITIVE_INFINITY,
  PERMISSIVE: 1.1,
  UNKNOWN: 1.25,
  DESIGNATED: 1,
  ALLOWED: 1,
};

interface QueueItem { node: number; score: number }

function pushQueue(queue: QueueItem[], item: QueueItem): void {
  queue.push(item);
  let index = queue.length - 1;
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2);
    if (queue[parent]!.score <= item.score) break;
    queue[index] = queue[parent]!;
    index = parent;
  }
  queue[index] = item;
}

function distanceMetres(left: [number, number], right: [number, number]): number {
  const radians = (value: number) => value * Math.PI / 180;
  const latitude = radians((left[1] + right[1]) / 2);
  const x = radians(right[0] - left[0]) * Math.cos(latitude);
  const y = radians(right[1] - left[1]);
  return Math.hypot(x, y) * 6_371_008.8;
}

export function distanceFromPolylineMetres(
  point: [number, number],
  route: [number, number][],
): number {
  if (route.length === 0) return Number.POSITIVE_INFINITY;
  if (route.length === 1) return distanceMetres(point, route[0]!);
  const radians = (value: number) => value * Math.PI / 180;
  const radius = 6_371_008.8;
  const longitudeScale = Math.cos(radians(point[1]));
  const local = (coordinate: [number, number]): [number, number] => [
    radians(coordinate[0] - point[0]) * longitudeScale * radius,
    radians(coordinate[1] - point[1]) * radius,
  ];
  let nearest = Number.POSITIVE_INFINITY;
  for (let index = 1; index < route.length; index += 1) {
    const [startX, startY] = local(route[index - 1]!);
    const [endX, endY] = local(route[index]!);
    const deltaX = endX - startX;
    const deltaY = endY - startY;
    const lengthSquared = deltaX * deltaX + deltaY * deltaY;
    const progress = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1,
      -(startX * deltaX + startY * deltaY) / lengthSquared,
    ));
    nearest = Math.min(nearest, Math.hypot(
      startX + progress * deltaX,
      startY + progress * deltaY,
    ));
  }
  return nearest;
}

function nearestNode(
  graph: RockdevTrailRoutingGraphDocumentV1,
  coordinate: [number, number],
): { id: number; coordinate: [number, number]; distanceMetres: number } | undefined {
  let nearest: { id: number; coordinate: [number, number]; distanceMetres: number } | undefined;
  for (const node of graph.nodes) {
    const nodeCoordinate: [number, number] = [node.longitude, node.latitude];
    const distance = distanceMetres(coordinate, nodeCoordinate);
    if (!nearest || distance < nearest.distanceMetres) {
      nearest = { id: node.id, coordinate: nodeCoordinate, distanceMetres: distance };
    }
  }
  return nearest;
}

function popLowest(queue: QueueItem[]): QueueItem | undefined {
  const lowest = queue[0];
  const tail = queue.pop();
  if (!lowest || !tail || queue.length === 0) return lowest;
  let index = 0;
  while (true) {
    const left = index * 2 + 1;
    if (left >= queue.length) break;
    const right = left + 1;
    const child = right < queue.length && queue[right]!.score < queue[left]!.score
      ? right : left;
    if (queue[child]!.score >= tail.score) break;
    queue[index] = queue[child]!;
    index = child;
  }
  queue[index] = tail;
  return lowest;
}

export function routeTrailGraph(
  graph: RockdevTrailRoutingGraphDocumentV1,
  request: TrailRouteRequest,
): TrailRouteResult {
  const start = nearestNode(graph, request.start);
  const destination = nearestNode(graph, request.destination);
  if (!start || !destination) throw new Error("The offline trail graph contains no routable nodes");
  if (start.distanceMetres > (request.maximumStartSnapMetres ?? 75)) {
    throw new Error("No mapped trail is within 75 m of the navigation start");
  }
  const destinationLimit = request.maximumDestinationSnapMetres ?? 500;
  if (destination.distanceMetres > destinationLimit) {
    return {
      coordinates: [request.start, request.destination],
      trailDistanceMetres: 0,
      offTrailDistanceMetres: distanceMetres(request.start, request.destination),
      warnings: ["No mapped trail is within 500 m; showing bearing and distance only."],
      edges: [],
    };
  }

  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const outgoing = new Map<number, RockdevTrailRoutingEdge[]>();
  for (const edge of graph.edges) {
    if (!Number.isFinite(accessMultiplier[edge.accessClass])) continue;
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }
  const costs = new Map<number, number>([[start.id, 0]]);
  const previous = new Map<number, RockdevTrailRoutingEdge>();
  const queue: QueueItem[] = [];
  pushQueue(queue, { node: start.id, score: 0 });
  const closed = new Set<number>();
  while (queue.length > 0) {
    const current = popLowest(queue)!;
    if (closed.has(current.node)) continue;
    if (current.node === destination.id) break;
    closed.add(current.node);
    for (const edge of outgoing.get(current.node) ?? []) {
      const nextNode = nodeById.get(edge.to);
      if (!nextNode) continue;
      const cost = costs.get(current.node)! + edge.distanceMetres *
        classMultiplier[edge.trailClass] * accessMultiplier[edge.accessClass];
      if (cost >= (costs.get(edge.to) ?? Number.POSITIVE_INFINITY)) continue;
      costs.set(edge.to, cost);
      previous.set(edge.to, edge);
      const heuristic = distanceMetres(
        [nextNode.longitude, nextNode.latitude],
        destination.coordinate,
      );
      pushQueue(queue, { node: edge.to, score: cost + heuristic });
    }
  }
  if (start.id !== destination.id && !previous.has(destination.id)) {
    throw new Error("No connected walking path reaches this destination");
  }
  const routeEdges: RockdevTrailRoutingEdge[] = [];
  let cursor = destination.id;
  while (cursor !== start.id) {
    const edge = previous.get(cursor);
    if (!edge) throw new Error("The trail route is incomplete");
    routeEdges.push(edge);
    cursor = edge.from;
  }
  routeEdges.reverse();
  const coordinates: [number, number][] = [request.start];
  if (start.distanceMetres > 1) coordinates.push(start.coordinate);
  for (const edge of routeEdges) {
    const node = nodeById.get(edge.to)!;
    coordinates.push([node.longitude, node.latitude]);
  }
  if (destination.distanceMetres > 1) coordinates.push(request.destination);
  const warnings = new Set<string>();
  if (routeEdges.some((edge) => edge.accessClass === "UNKNOWN")) {
    warnings.add("Some mapped segments have unknown access; mapped does not mean permitted.");
  }
  if (routeEdges.some((edge) => edge.accessClass === "PERMISSIVE")) {
    warnings.add("This route uses permissive-access trail segments.");
  }
  if (start.distanceMetres > 1) {
    warnings.add("The initial leg is off-trail; access and terrain are not evaluated.");
  }
  if (destination.distanceMetres > 1) {
    warnings.add("The final dashed leg is off-trail; access and terrain are not evaluated.");
  }
  return {
    coordinates,
    trailDistanceMetres: routeEdges.reduce((sum, edge) => sum + edge.distanceMetres, 0),
    offTrailDistanceMetres: start.distanceMetres + destination.distanceMetres,
    warnings: [...warnings],
    edges: routeEdges.map(({ trailClass, accessClass, name, ref }) => ({
      trailClass,
      accessClass,
      ...(name ? { name } : {}),
      ...(ref ? { ref } : {}),
    })),
  };
}

export function routeBearingDegrees(
  from: [number, number],
  to: [number, number],
): number {
  const radians = (value: number) => value * Math.PI / 180;
  const degrees = (value: number) => value * 180 / Math.PI;
  const leftLatitude = radians(from[1]);
  const rightLatitude = radians(to[1]);
  const longitudeDelta = radians(to[0] - from[0]);
  const y = Math.sin(longitudeDelta) * Math.cos(rightLatitude);
  const x = Math.cos(leftLatitude) * Math.sin(rightLatitude) -
    Math.sin(leftLatitude) * Math.cos(rightLatitude) * Math.cos(longitudeDelta);
  return (degrees(Math.atan2(y, x)) + 360) % 360;
}
