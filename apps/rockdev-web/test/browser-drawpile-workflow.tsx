// Real application components with synthetic HTTP and native-frame boundaries.
import {createRoot} from 'react-dom/client';
import {ConfigProvider} from 'antd';
import {RockdevMediaPanel} from '../src/RockdevMediaPanel.js';
import {DrawpileWorkflowProvider} from '../src/DrawpileWorkflowContext.js';
import {RockdevOfflineProvider} from '../src/RockdevOfflineContext.js';
import {PhotoUploadsProvider} from '../src/PhotoUploads.js';
import {LanguageProvider} from '../src/language.js';
import {initializePreferences} from '../src/workspace-preferences.js';
import '../src/styles.css';

initializePreferences({language:'en',theme:'light'});
const session={authenticated:true as const,user:{id:'10000000-0000-4000-8000-000000000099',displayName:'Fixture author'}};
createRoot(document.getElementById('root')!).render(<LanguageProvider><ConfigProvider>
  <RockdevOfflineProvider session={session}><PhotoUploadsProvider><DrawpileWorkflowProvider>
    <RockdevMediaPanel placeId="10000000-0000-4000-8000-000000000001" compact/>
  </DrawpileWorkflowProvider></PhotoUploadsProvider></RockdevOfflineProvider>
</ConfigProvider></LanguageProvider>);
