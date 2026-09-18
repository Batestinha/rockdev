-- Invoker-security discovery views retain the worker's narrow read boundary.
GRANT SELECT ON rockdev.discovery_boulder_changes,rockdev.discovery_current_evidence,
 rockdev.discovery_candidates,rockdev.discovery_jobs,rockdev.discovery_visual_surface_hypotheses,
 rockdev.discovery_road_corridor_packets,rockdev.discovery_road_corridors
 TO rockdev_mergin_worker;
