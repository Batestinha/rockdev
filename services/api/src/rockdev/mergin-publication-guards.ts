import type { PoolClient } from "pg";

/** Check only while holding the existing project publication lock; supports pre-048 images/databases. */
export async function hasUnresolvedPlaceCommand(client:PoolClient,projectId:string,exceptCommandId?:string):Promise<boolean> {
  const capability=await client.query<{place_commands:boolean}>("SELECT to_regclass('rockdev.place_mergin_commands') IS NOT NULL AS place_commands");
  if(capability.rows[0]?.place_commands!==true)return false;
  const result=await client.query<{unresolved:boolean}>(`SELECT EXISTS(SELECT 1 FROM rockdev.place_mergin_commands c
    JOIN rockdev.current_place_mergin_command_status s ON s.command_id=c.id
    WHERE c.source_project_id=$1 AND ($2::uuid IS NULL OR c.id<>$2) AND s.status IN ('publishing','committed')) AS unresolved`,
    [projectId,exceptCommandId??null]);
  return result.rows[0]?.unresolved!==false;
}
