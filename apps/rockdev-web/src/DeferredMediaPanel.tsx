import {deferredWorkflow,workflowChunkUrl} from './deferred-workflow.js';

// Share one deferred component across place and candidate workflows.
export const RockdevMediaPanel=deferredWorkflow(async()=>({default:(await import('./RockdevMediaPanel.js')).RockdevMediaPanel}),workflowChunkUrl('RockdevMediaPanel'),'RockdevMediaPanel');
