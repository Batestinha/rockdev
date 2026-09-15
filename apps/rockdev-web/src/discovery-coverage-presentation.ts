import type { RockdevCoverageStatusV4 } from "@topomare/rockdev-contracts";

export function discoveryViewportSummary(viewport: RockdevCoverageStatusV4["viewport"]): { title: string; detail: string } {
  if (!viewport) return { title: "Zoom in to check discovery coverage", detail: "Discovery progress is reported for a bounded map view." };
  if (viewport.total === 0) {
    const acquiring = viewport.acquisitionTotal > 0;
    return { title: "No discovery scans registered in this view",
      detail: acquiring
        ? `Source acquisition covers ${viewport.acquisitionTotal} areas here; ${viewport.acquisitionCompleted} are finished, including areas without source coverage. Discovery scans are not yet registered.`
        : "This view has no registered discovery inputs. Missing candidates do not mean there are no boulders." };
  }
  const progress = `${viewport.completed} of ${viewport.total} registered scan jobs completed`;
  const state = { UNCONFIGURED: "Discovery inputs not configured", QUEUED: "Discovery inputs queued",
    ACQUIRING: "Acquiring discovery inputs", SCANNING: "Discovery scans pending or running",
    PROCESSED: "Available inputs processed", PAUSED: "Discovery processing paused" }[viewport.state];
  return { title: state, detail: `${progress}. These jobs cover available source areas, not every location in this view.` };
}
