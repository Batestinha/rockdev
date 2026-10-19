export type SheetDetent = "closed" | "peek" | "intermediate" | "near-full";

export const SHEET_DETENTS: readonly SheetDetent[] = ["closed", "peek", "intermediate", "near-full"];

export function sheetHeight(detent: SheetDetent, viewportHeight: number, safeAreaTop = 0, navigationInset = 64): number {
  if (detent === "closed") return 0;
  const nearFull = Math.max(0, viewportHeight - safeAreaTop - 76 - navigationInset);
  const peek = Math.min(nearFull, Math.min(152, Math.max(120, viewportHeight * 0.17)));
  if (detent === "peek") return peek;
  if (detent === "near-full") return nearFull;
  return Math.min(Math.max(peek + 48, viewportHeight * 0.5), Math.max(peek, nearFull - 48));
}

export function nextSheetDetent(current: SheetDetent, direction: "up" | "down", canPeek: boolean): SheetDetent {
  const detents: readonly SheetDetent[] = canPeek ? SHEET_DETENTS : ["closed", "intermediate", "near-full"];
  const index = detents.indexOf(current);
  if (index < 0) return direction === "up" ? "near-full" : "closed";
  return detents[Math.max(0, Math.min(detents.length - 1, index + (direction === "up" ? 1 : -1)))]!;
}

export function nearestSheetDetent(height: number, viewportHeight: number, canPeek: boolean, velocityY = 0): SheetDetent {
  const currentHeight = Math.max(0, Math.min(viewportHeight, height));
  const available: readonly SheetDetent[] = canPeek ? SHEET_DETENTS : ["closed", "intermediate", "near-full"];
  if (Math.abs(velocityY) >= 0.45) {
    const ordered = available.map(detent => ({detent, height: sheetHeight(detent, viewportHeight)}));
    const current = ordered.reduce((best, item) => Math.abs(item.height - currentHeight) < Math.abs(best.height - currentHeight) ? item : best);
    return nextSheetDetent(current.detent, velocityY < 0 ? "up" : "down", canPeek);
  }
  return available.reduce((best, detent) =>
    Math.abs(sheetHeight(detent, viewportHeight) - currentHeight) < Math.abs(sheetHeight(best, viewportHeight) - currentHeight)
      ? detent : best);
}

export function settleSheetDetent(start:SheetDetent,startHeight:number,height:number,viewportHeight:number,canPeek:boolean,velocityY=0):SheetDetent {
  const distance=startHeight-height;
  if(Math.abs(distance)>=48||Math.abs(velocityY)>=0.45){
    const upward=Math.abs(distance)>=48?distance<0:velocityY<0;
    return nextSheetDetent(start,upward?"up":"down",canPeek);
  }
  return nearestSheetDetent(height,viewportHeight,canPeek,velocityY);
}
