import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {DiscoveryDownloadsSchema} from '@topomare/rockdev-contracts';
import {DownloadLifecycle,downloadPhaseLabels} from '../src/DownloadLifecycle.js';
import {LanguageProvider,translate} from '../src/language.js';
import {getPreferences,publishPreferences} from '../src/workspace-preferences.js';
import {scanAreaMessage,scanStages} from '../src/discovery-progress.js';
import type {DiscoveryScanCoverageProperties} from '@topomare/rockdev-contracts';

let priorLanguage=getPreferences().language;
beforeEach(()=>{priorLanguage=getPreferences().language;publishPreferences({language:'en'});});
afterEach(()=>publishPreferences({language:priorLanguage}));
const downloads=DiscoveryDownloadsSchema.parse({status:'DOWNLOADING',queuedAreas:4,processingBacklog:2,backlogLimit:25,
  lastActivityAt:'2026-10-07T21:50:57Z',recent:[{
    cellId:'39601aec-fbba-5fe7-8733-f8db143c7f0e',jobId:'eccad26e-1f55-4fba-b217-6f8ddc0ee49e',
    phase:'DOWNLOADING',center:[-8,39],totalFiles:100,validatedFiles:14,publishedFiles:14,totalBytes:1000000,
    validatedBytes:140000,startedAt:'2026-10-07T21:42:00Z',lastActivityAt:'2026-10-07T21:50:57Z',completedAt:null,
    heartbeatAt:'2026-10-07T21:50:57Z',workerAlive:true,failureCode:null,retryAt:null,
    currentFile:{ordinal:14,collection:'MDT-50cm',name:'fixture.tif',expectedBytes:10000,state:'DOWNLOADING'},
  }]});
const render=(online=true,stale=false)=>renderToStaticMarkup(<LanguageProvider>
  <DownloadLifecycle downloads={downloads} online={online} stale={stale} onLocate={()=>{}}/>
</LanguageProvider>);

describe('download report factuality',()=>{
  it('does not present an unexpired lease as a live process or transfer',()=>{
    // This same payload is possible after the host has stopped its worker.
    const html=render();
    expect(html).toContain('Last reported: downloading data');
    expect(html).toContain('Last worker report:');
    expect(html).toContain('does not confirm a worker is running now');
    expect(html).toContain('Last reported file: 15 / 100');
    expect(html).toContain('14 / 100 files verified');
    expect(html).not.toContain('Downloading data now');
    expect(html).not.toContain('<progress');
    expect(html).not.toContain('Current file transfer in progress');
  });
  it('retains explicit offline and stale response warnings',()=>{
    expect(render(false,true)).toContain('Offline · last received download status');
    expect(render(true,true)).toContain('Download status is out of date');
  });
  it('uses last-reported language consistently on the map and in both languages',()=>{
    for(const stage of ['DOWNLOADING','VALIDATING'] as const){
      expect(scanStages[stage].label).toBe(downloadPhaseLabels[stage]);
      expect(scanStages[stage].label).toMatch(/^Last reported:/u);
      expect(translate('pt',scanStages[stage].label)).toMatch(/^Último estado comunicado:/u);
      expect(scanAreaMessage({stage} as DiscoveryScanCoverageProperties)).toContain('last worker report');
    }
  });
});
