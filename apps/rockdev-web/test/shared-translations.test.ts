import {describe,expect,it} from 'vitest';
import {explorerPortuguese} from '@topomare/rockexplorer';
import {hasPortugueseTranslation,translate} from '../src/language.js';
describe('shared Rockexplorer strings in Portuguese',()=>{
  it('uses the shared table before the placeholder-pattern fallback',()=>{
    expect(translate('pt','Route progress')).toBe('Progresso do itinerário');
    expect(translate('pt','Route planner')).toBe('Itinerário');
    expect(translate('pt','Guidance')).toBe('Navegação');
  });
  it('knows every shared key, so none can be translated word by word',()=>{
    const unknown=Object.keys(explorerPortuguese).filter(key=>!hasPortugueseTranslation(key));
    expect(unknown).toEqual([]);
    // A key Rockdev never listed resolves through the shared table, not through a template with placeholders.
    expect(translate('pt','Searching 1 downloaded map region.')).toBe('A pesquisar 1 região do mapa descarregada.');
  });
  it('keeps Rockdev words where Rockdev has its own',()=>{
    expect(translate('pt','Route from here')).toBe('Itinerário a partir daqui');
    expect(translate('en','Route progress')).toBe('Route progress');
  });
  it('keeps climbing Sport separate from the imported sport activity field',()=>{
    expect(translate('pt','Sport')).toBe('Desportiva');
    expect(translate('pt','Sport activity')).toBe('Desporto');
  });
});
