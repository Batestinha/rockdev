import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Alert,Button,Card,ConfigProvider,Empty,Form,Input,Select,Skeleton,Space,Tag} from 'antd';
import enUS from 'antd/locale/en_US.js';
import ptPT from 'antd/locale/pt_PT.js';
import {applicationTheme} from '../src/application-theme.js';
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
  return <Form layout="vertical" onFinish={()=>setSaved(true)}><Form.Item label={t('Name')} htmlFor="gallery-name">
    <Input id="gallery-name" value={value} onChange={event=>{setValue(event.target.value);setSaved(false);}}/>
  </Form.Item><Space wrap><Button type="primary" htmlType="submit">{t('Save')}</Button><Button onClick={()=>{setValue('North ridge');setSaved(false);}}>{t('Cancel')}</Button></Space>
  {saved?<Alert style={{marginTop:16}} type="success" message={t('Saved on this device')}/>:null}</Form>;
}
function Gallery(){
  const {theme,language}=useWorkspacePreferences(),{t}=useLanguage(),[section,setSection]=useState('edit');
  return <ConfigProvider theme={applicationTheme(theme)} locale={language==='pt'?ptPT.default:enUS.default}>
    <main className="design-gallery"><h1>RockDev · Design system</h1>
      <WorkflowHeading title={t('Workspace')} description={t('Prepare downloads, protect this device and reconcile saved work.')}
        actions={<Space wrap><Select aria-label="Gallery theme" value={theme} onChange={theme=>publishPreferences({theme})}
          options={[{value:'light',label:'Light'},{value:'dark',label:'Dark'}]}/>
          <Select aria-label="Gallery language" value={language} onChange={language=>publishPreferences({language})}
            options={[{value:'en',label:'English'},{value:'pt',label:'Português'}]}/></Space>}/>
      <div className="design-gallery-grid"><Card title={t('Overview')}>
        <TaskSections label="Gallery sections" active={section} onChange={setSection} items={[
          {key:'edit',label:t('Edit'),children:<DraftExample/>},
          {key:'details',label:t('Technical details'),children:<p>+240 m · 1.8 km · T3</p>},
        ]}/>
      </Card><Card title={t('Saved work and sync')}>
        <WorkflowSection title={t('Device protection')}><Space wrap><Tag>{t('Draft')}</Tag><Tag color="green">{t('Saved on this device')}</Tag></Space></WorkflowSection>
        <Alert type="warning" showIcon message={t('Offline')} description={t('Your other work remains available. Retry when connected.')}
          action={<Button>{t('Retry')}</Button>}/>
      </Card><Card title={t('Loading workspace…')}><Skeleton active/></Card>
      <Card title={t('List')}><Empty description={t('No matching records')}/></Card></div>
    </main>
  </ConfigProvider>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><Gallery/></LanguageProvider>);
