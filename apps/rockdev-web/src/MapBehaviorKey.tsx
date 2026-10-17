import {Typography} from 'antd';
import {candidateGroupPresentation,candidatePresentation} from './presentation-registry.js';
import {useLanguage} from './language.js';
export function MapBehaviorKey(){
  const {t}=useLanguage();
  return <>
    <details><summary>{t('Candidate evidence groups')}</summary>
      {Object.values(candidateGroupPresentation).map(group=><div className="legend-candidate-group" role="group" aria-label={t(group.label)} key={group.label}>
        <Typography.Text className="legend-heading">{t(group.label)}</Typography.Text>
        {group.kinds.map(kind=><span className="legend-row" key={kind}>{t(candidatePresentation[kind].label)}</span>)}
        <Typography.Text type="secondary">{t(group.description)}</Typography.Text>
      </div>)}
    </details>
    <details><summary>{t('Container marker behavior')}</summary>
      <p>{t('S, A and R identify sectors, areas and regions. Their badge is derived from child lifecycles and shows Early or Advanced.')}</p>
      <p>{t('Opening a container reveals its immediate children. Neighboring containers remain available at each level, using the configured region, area and sector colors. Selecting a boulder keeps its container context.')}</p>
      <p>{t('Without an open selection, zoom controls the visible hierarchy level. Object, stage and characteristic filters always apply.')}</p>
    </details>
  </>;
}
