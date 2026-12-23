import "../src/ui.css";
import { Alert, Button, Card, ComboBox, Empty, Field, Form, Input, Skeleton, Space, Tag } from "@topomare/ui";
import { AppearanceProvider } from "@topomare/ui";
import {useState} from 'react';
import {createRoot} from 'react-dom/client';

import {LanguageProvider,useLanguage} from '../src/language.js';
import {initializePreferences,publishPreferences} from '../src/workspace-preferences.js';
import {useWorkspacePreferences} from '../src/use-workspace-preferences.js';
import {WorkflowHeading,WorkflowSection} from '../src/WorkflowSurface.js';
import {TaskSections} from '../src/TaskSections.js';
import '../src/styles.css';

initializePreferences();
publishPreferences({language:new URLSearchParams(location.search).get('language')==='pt'?'pt':'en',
  theme:new URLSearchParams(location.search).get('theme')==='dark'?'dark':'light'});
function DraftExample(){
  const {t}=useLanguage(),[value,setValue]=useState('North ridge'),[saved,setSaved]=useState(false);
  return <Form layout="vertical" onValidSubmit={()=>setSaved(true)}><Field label={t('Name')} htmlFor="gallery-name">
    <Input id="gallery-name" value={value} onChange={event=>{setValue(event.target.value);setSaved(false);}} />
  </Field><Space wrap><Button variant="primary" type="submit">{t('Save')}</Button><Button onClick={()=>{setValue('North ridge');setSaved(false);}}>{t('Cancel')}</Button></Space>
  {saved?<Alert style={{marginTop:16}} tone="success" title={t('Saved on this device')} />:null}</Form>;
}
function Gallery(){
  const {theme,language}=useWorkspacePreferences(),{t}=useLanguage(),[section,setSection]=useState('edit');
  return <AppearanceProvider app="fixture" theme={theme}>
    <main className="design-gallery"><h1>RockDev · Design system</h1>
      <WorkflowHeading title={t('Workspace')} description={t('Prepare downloads, protect this device and reconcile saved work.')}
        actions={<Space wrap><ComboBox aria-label="Gallery theme" value={theme} onChange={theme=>publishPreferences({theme})} options={[{value:'light',label:'Light'},{value:'dark',label:'Dark'}]} />
          <ComboBox aria-label="Gallery language" value={language} onChange={language=>publishPreferences({language})} options={[{value:'en',label:'English'},{value:'pt',label:'Português'}]} /></Space>}/>
      <div className="design-gallery-grid"><Card title={t('Overview')}>
        <TaskSections label="Gallery sections" active={section} onChange={setSection} items={[
          {key:'edit',label:t('Edit'),children:<DraftExample/>},
          {key:'details',label:t('Technical details'),children:<p>+240 m · 1.8 km · T3</p>},
        ]}/>
      </Card><Card title={t('Saved work and sync')}>
        <WorkflowSection title={t('Device protection')}><Space wrap><Tag>{t('Draft')}</Tag><Tag color="green">{t('Saved on this device')}</Tag></Space></WorkflowSection>
        <Alert tone="warning" withIcon title={t('Offline')} detail={t('Your other work remains available. Retry when connected.')} action={<Button>{t('Retry')}</Button>} />
      </Card><Card title={t('Loading workspace…')}><Skeleton role="status" /></Card>
      <Card title={t('List')}><Empty description={t('No matching records')} /></Card></div>
    </main>
  </AppearanceProvider>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><Gallery/></LanguageProvider>);
