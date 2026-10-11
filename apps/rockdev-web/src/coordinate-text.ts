/** Human-facing coordinate text is latitude first; geometry remains longitude first. */
export function formatCoordinateLines(coordinates:readonly (readonly number[])[]):string{
  return coordinates.map(([longitude,latitude])=>`${latitude}, ${longitude}`).join('\n');
}

export function parseCoordinateLines(value:string|undefined):[number,number][]{
  if(!value?.trim())return [];
  return value.split(/\r?\n/u).filter(line=>line.trim()).map((line,index)=>{
    const parts=line.split(',').map(part=>part.trim());
    const latitude=Number(parts[0]),longitude=Number(parts[1]);
    if(parts.length!==2||parts.some(part=>!part)||!Number.isFinite(latitude)||!Number.isFinite(longitude)||
      latitude < -90||latitude > 90||longitude < -180||longitude > 180){
      throw new Error(`Route point ${index+1} must be latitude, longitude`);
    }
    return [longitude,latitude];
  });
}
