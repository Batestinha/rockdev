import {ObjectIcon} from '@topomare/rockexplorer/ObjectIcon'
// A search area someone created, explored inside Explore. Its record belongs to RockExplorer; RockDev forwards each
// step, and the owner checks the grant and the revision again.
import {useState} from 'react'
import {AdwaitaBanner} from '@topomare/ui'
import type {Context} from '@rock/contract'
import {can, Read} from './common.js'
import {ExplorationPanel, type Explored, type Footprint, type Patch, type Steps} from './exploring.js'
import {segment} from './records.js'

export interface Area {
  id:string; name:string; revision:number; target:'BOULDER'|'CLIFF'; state:'OPEN'|'COMPLETED'|'BUSTED'; closedByFirstFind:boolean
  footprint:Footprint|null
  exploration:{revision:number; reopened:number; discoveries:number; placeIds:string[]
    searched:{share:number|null; squareMetres:number|null; areaSquareMetres:number|null; patches:number}}
  searchedGround:Patch[]
}
export const exploredArea = (area:Area):Explored => ({id:area.id, revision:area.revision, name:area.name, state:area.state, area:true, footprint:area.footprint,
  discoveries:area.exploration.discoveries, reopened:area.exploration.reopened, searched:area.exploration.searched, patches:area.searchedGround})

export function AreaTool({ctx, id}: {ctx:Context; id:string}) {
  const {t} = ctx
  return <Read<{areas:Area[]}> ctx={ctx} path="/v1/rockdev/search-areas?busted=true&completed=true">{({areas}) => {
    const area = areas.find(entry => entry.id === id)
    return area ? <AreaPanel ctx={ctx} original={area}/> : <AdwaitaBanner>{t('This search area is not available.', 'Esta área de procura não está disponível.')}</AdwaitaBanner>
  }}</Read>
}

function AreaPanel({ctx, original}: {ctx:Context; original:Area}) {
  const {t, navigate} = ctx
  const [area, update] = useState(original)
  const path = '/v1/rockdev/search-areas/' + segment(area.id) + '/exploration'
  const explore = (action:object, reason:string) => ({path, body:{expectedAggregateRevision:area.revision, reason, action}})
  const steps:Steps = {
    searched:(patchId, geometry, searchedAt) => geometry
      ? explore({type:'SEARCHED', patchId, geometry, searchedAt}, 'Searched ground drawn in Explore')
      : explore({type:'SEARCHED_WHOLE', patchId, searchedAt}, 'Whole area marked searched in Explore'),
    withdraw:patchId => explore({type:'WITHDRAW_SEARCHED', patchId}, 'Searched ground withdrawn in Explore'),
    // Busting is the stage the owner always had for a search area; completing and reopening are steps of exploring it.
    decide:to => to === 'BUSTED'
      ? {path:'/v4/rockdev/places/' + segment(area.id) + '/transitions', body:{expectedAggregateRevision:area.revision, lifecycle:'BUSTED', reason:'Search area busted in Explore'}}
      : explore({type:to === 'COMPLETED' ? 'COMPLETE' : 'REOPEN'}, to === 'COMPLETED' ? 'Search area completed in Explore' : 'Search area opened again in Explore'),
    done:(result, step) => {
      const next = (result as {area?:Area}).area
      update(next ?? {...area, revision:area.revision + 1, ...(step === 'BUSTED' ? {state:'BUSTED' as const} : {})})
    },
    boundary:can(ctx, 'curate') ? () => navigate('area', {draw:'boundary'}) : undefined
  }
  const stateName = area.state === 'BUSTED' ? t('Busted', 'Sem interesse') : area.state === 'COMPLETED'
    ? (area.closedByFirstFind ? t('Closed at its first find', 'Fechada à primeira descoberta') : t('Completed', 'Concluída')) : t('Open', 'Aberta')
  return <>
    <header><h2><ObjectIcon kind="SEARCH_AREA" context="heading" target={area.target} busted={area.state === 'BUSTED'}/> {area.name || t('Search area', 'Área de procura')}</h2>
      <small data-area-state={area.state}>{t('Search area', 'Área de procura')} · {area.target === 'CLIFF' ? t('Cliffs', 'Falésias') : t('Boulders', 'Blocos')} · {stateName}</small></header>
    <ExplorationPanel ctx={ctx} subject={exploredArea(area)} steps={steps} noun={{english:'search area', portuguese:'área de procura'}}/>
  </>
}
