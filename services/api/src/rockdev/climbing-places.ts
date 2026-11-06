import {z} from 'zod';
import {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingEditorPlacesQuerySchema,type ClimbingEditorPlacesQuery} from '@topomare/rockexplorer/climbing/editor-places';
import {RecordIdSchema} from '@topomare/rockexplorer/climbing/model';

/** Existing editor URLs transport one owner projection. No local place query,
 * name replacement or source-specific semantic fallback belongs on this path. */
export class ClimbingPlaces{
  constructor(private readonly owner:ClimbingClient){}
  page(credential:string,view:ClimbingEditorPlacesQuery['view'],raw:unknown){
    const input=z.record(z.unknown()).parse(raw),{parentPlaceId,rootPlaceId,includeArchived,includeBusted,...query}=input;
    const boolean=z.union([z.boolean(),z.enum(['true','false']).transform(v=>v==='true')]);
    return this.owner.editorPlaces(credential,ClimbingEditorPlacesQuerySchema.parse({...query,view,
      ...(parentPlaceId!==undefined?{parent:RecordIdSchema.parse(parentPlaceId)}:{}),
      ...(rootPlaceId!==undefined?{root:RecordIdSchema.parse(rootPlaceId)}:{}),
      ...(includeArchived!==undefined&&query.archive===undefined?{archive:boolean.parse(includeArchived)?'ALL':'ACTIVE'}:{}),
      ...(includeBusted!==undefined?{includeBusted:boolean.parse(includeBusted)}:{})}));
  }
  async detail(credential:string,id:string){
    const result=await this.owner.editorPlace(credential,RecordIdSchema.parse(id)),physical=result.place.kind==='BOULDER';
    // These are transport capabilities, not grants. The owner checks the exact
    // mutation permission and revision again when the person acts.
    const direct={transport:'DIRECT' as const},blocked={transport:'BLOCKED' as const,reason:'invalid_place_kind' as const};
    return {...result,capabilities:{rename:direct,lifecycle:direct,position:physical?direct:blocked,geometry:physical?blocked:direct}};
  }
}
