import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider } from 'antd';
import { TopoBrowse } from '../src/PlaceInventory.js';
import { RockdevOfflineProvider } from '../src/RockdevOfflineContext.js';
import { PhotoUploadsProvider } from '../src/PhotoUploads.js';
import '../src/styles.css';

function Fixture() {
  const [mode, setMode] = useState<'flat'|'tree'>('flat');
  return <TopoBrowse online query="" mode={mode} sort="path" archive="ALL" refreshVersion={0}
    onMode={setMode} onSort={() => {}} onArchive={() => {}} onBoulder={() => {}}/>;
}
createRoot(document.getElementById('root')!).render(<ConfigProvider>
  <RockdevOfflineProvider session={{ authenticated: true, user: {
    id: '11111111-1111-4111-8111-111111111111', displayName: 'Synthetic browser fixture',
  } }}><PhotoUploadsProvider><Fixture/></PhotoUploadsProvider></RockdevOfflineProvider>
</ConfigProvider>);
