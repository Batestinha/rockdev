import type {ComponentProps} from 'react';
import {CoordinateDetailsPanel as SharedInspector} from '@topomare/rockexplorer';
import {loadIcnfContext,loadLandContext,loadCadastralContext} from './coordinate-context-api.js';
const provider={icnf:loadIcnfContext,land:loadLandContext,cadastral:loadCadastralContext};
export function CoordinateDetailsPanel(props:Omit<ComponentProps<typeof SharedInspector>,'provider'>){return <SharedInspector {...props} provider={provider}/>;}
