const surfaceLabels:Record<string,string>={
  BUILDING:"a building",ARTIFICIAL_STRUCTURE:"a wall or another artificial structure",ROAD_SURFACE:"a road surface",
  BEACH_FURNITURE:"beach furniture",VEHICLE:"a vehicle",BOAT:"a boat",
};

export function discoveryReviewReason(reason:string):string {
  if(reason==="APRON_SOURCE_HEIGHT_UNVERIFIED")
    return "Earlier scanner rule: Source cliff height is unverified. A rockfall search location needs a measured source cliff height strictly above 20 m.";
  if(reason==="APRON_SOURCE_HEIGHT_NOT_ABOVE_ROCKFALL_MINIMUM"||reason==="APRON_SOURCE_HEIGHT_NOT_ABOVE_SHORT_CLIFF_MAXIMUM")
    return "Earlier scanner rule: Source cliff height is 20 m or less. A rockfall search location requires a measured source cliff height strictly above 20 m; short cliffs are assessed separately as direct candidates.";
  if(reason==="BOULDER_HEIGHT_UNVERIFIED")
    return "Earlier scanner rule: Exposed height is unverified. A boulder prediction needs a measured height from 2 m to 10 m, even when the object is confirmed present.";
  if(reason==="BOULDER_HEIGHT_BELOW_MINIMUM")
    return "Earlier scanner rule: Measured exposed height is below the 2 m minimum for boulder predictions.";
  if(reason==="BOULDER_HEIGHT_ABOVE_MAXIMUM")
    return "Earlier scanner rule: Measured exposed height exceeds the 10 m maximum for boulder predictions.";
  if(reason==="BOOTSTRAP_VISUAL_REVIEW_REQUIRED")
    return "The initial image detector has not established that this object is rock. Confirm it in source imagery or in the field.";
  if(reason.startsWith("VISUAL_SURFACE_REVIEW_")) {
    const kind=reason.slice("VISUAL_SURFACE_REVIEW_".length).split(":")[0]!;
    return `Image evidence overlaps ${surfaceLabels[kind]??"a possible artificial surface"}; this needs review.`;
  }
  if(reason.startsWith("ROAD_CORRIDOR_"))return "The proposed object or its base overlaps a mapped road corridor; this needs review.";
  return reason.toLowerCase().replaceAll("_"," ");
}
