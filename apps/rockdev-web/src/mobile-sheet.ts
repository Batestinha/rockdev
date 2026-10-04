export type SheetDetent = "closed" | "card" | "full";

export const SHEET_DETENTS: readonly SheetDetent[] = ["closed", "card", "full"];

export function sheetHeight(detent: SheetDetent, viewportHeight: number, appBarHeight = 56): number {
  if (detent === "closed") return 0;
  if (detent === "card") return Math.min(128, Math.max(96, viewportHeight * 0.16));
  return Math.max(0, viewportHeight - appBarHeight);
}

export function nextSheetDetent(current: SheetDetent, direction: "up" | "down", canCard: boolean): SheetDetent {
  const detents: readonly SheetDetent[] = canCard ? SHEET_DETENTS : ["closed", "full"];
  const index = detents.indexOf(current);
  if (index < 0) return direction === "up" ? "full" : "closed";
  return detents[Math.max(0, Math.min(detents.length - 1, index + (direction === "up" ? 1 : -1)))]!;
}

export function nearestSheetDetent(height: number, viewportHeight: number, canCard: boolean, velocityY = 0): SheetDetent {
  const currentHeight = Math.max(0, Math.min(viewportHeight, height));
  const available: readonly SheetDetent[] = canCard ? SHEET_DETENTS : ["closed", "full"];
  if (Math.abs(velocityY) >= 0.45) {
    const ordered = available.map(detent => ({detent, height: sheetHeight(detent, viewportHeight)}));
    const current = ordered.reduce((best, item) => Math.abs(item.height - currentHeight) < Math.abs(best.height - currentHeight) ? item : best);
    return nextSheetDetent(current.detent, velocityY < 0 ? "up" : "down", canCard);
  }
  return available.reduce((best, detent) =>
    Math.abs(sheetHeight(detent, viewportHeight) - currentHeight) < Math.abs(sheetHeight(best, viewportHeight) - currentHeight)
      ? detent : best);
}

export function settleSheetDetent(start:SheetDetent,startHeight:number,height:number,viewportHeight:number,canCard:boolean,velocityY=0):SheetDetent {
  const distance=startHeight-height;
  if(Math.abs(distance)>=48||Math.abs(velocityY)>=0.45){
    const upward=Math.abs(distance)>=48?distance<0:velocityY<0;
    return nextSheetDetent(start,upward?"up":"down",canCard);
  }
  return nearestSheetDetent(height,viewportHeight,canCard,velocityY);
}
