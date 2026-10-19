import {publishPreferences} from '../src/workspace-preferences.js';
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ConfigProvider,Typography} from 'antd';
import {PlaceInventory} from '../src/PlaceInventory.js';
import {RockdevMediaPanel} from '../src/RockdevMediaPanel.js';
import {RockdevOfflineProvider} from '../src/RockdevOfflineContext.js';
import {PhotoUploadsProvider} from '../src/PhotoUploads.js';
import {LanguageProvider} from '../src/language.js';
import '../src/styles.css';

function Fixture(){
  const [mode,setMode]=useState<'flat'|'tree'>('flat');
  const [placeId,setPlaceId]=useState<string>();
  return <div className="rockdev-map-workspace place-inventory-mode">
    <PlaceInventory online offlinePlaces={[]} query="" archive="ALL" mode={mode} sort="path" characteristicFilters={[]}
      refreshVersion={0} onMode={setMode} onSort={()=>{}} onArchive={()=>{}}
      onOpenPlace={setPlaceId} onOpenCandidate={()=>{}} onShowMedia={setPlaceId}
      onShowMap={id=>{(window as unknown as {shownMapPlaceId?:string}).shownMapPlaceId=id;}}/>
    <aside className="rockdev-tool-rail" aria-label="Workspace context">
      <div className="workspace-panel-heading"><Typography.Title level={4}>Selected Boulder</Typography.Title></div>
      {placeId?<RockdevMediaPanel placeId={placeId} compact includeArchived refreshVersion={0}/>:null}
    </aside>
  </div>;
}
publishPreferences({language:'en',theme:'light'});
createRoot(document.getElementById('root')!).render(<LanguageProvider><ConfigProvider><RockdevOfflineProvider session={{authenticated:true,
  user:{id:'11111111-1111-4111-8111-111111111111',displayName:'Synthetic browser fixture'}}}>
  <PhotoUploadsProvider><Fixture/></PhotoUploadsProvider></RockdevOfflineProvider></ConfigProvider></LanguageProvider>);
