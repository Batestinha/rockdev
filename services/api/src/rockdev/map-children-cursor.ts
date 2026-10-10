import {createHash} from 'node:crypto';
import {canonicalJson,UuidSchema,type RockdevMapChildrenQuery} from '@topomare/rockdev-contracts';
import {z} from 'zod';
const Cursor=z.object({scope:z.string().regex(/^[a-f0-9]{64}$/u),kind:z.enum(['B','C']),id:UuidSchema}).strict();
const scope=(q:RockdevMapChildrenQuery)=>createHash('sha256').update(canonicalJson({
  parent:q.parentPlaceId??null,archive:q.includeArchived,bounds:[q.west??null,q.south??null,q.east??null,q.north??null],
})).digest('hex');
export function mapChildrenCursor(q:RockdevMapChildrenQuery){
  if(!q.cursor)return;
  const value=Cursor.parse(JSON.parse(Buffer.from(q.cursor,'base64url').toString('utf8')));
  if(value.scope!==scope(q))throw Error('Map child cursor belongs to another parent or viewport');
  return value;
}
export function nextMapChildrenCursor(q:RockdevMapChildrenQuery,last:{kind:'B'|'C';id:string}){
  return Buffer.from(JSON.stringify(Cursor.parse({scope:scope(q),...last}))).toString('base64url');
}
