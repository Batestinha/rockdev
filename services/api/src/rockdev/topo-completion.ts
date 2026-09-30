import {z} from 'zod';
import {UuidSchema,rockdevProblemComplete,rockdevProblemDrawingStatus} from '@topomare/rockdev-contracts';

const Counts=z.object({activeLinePixelCounts:z.record(UuidSchema,z.number().int().nonnegative().safe())}).passthrough();
export function verifiedProblemPixelCounts(result:unknown):Record<string,number>|undefined{
  const parsed=Counts.safeParse(result);
  return parsed.success?parsed.data.activeLinePixelCounts:undefined;
}

export function problemPublicationBlocker(input:{problemId:string;description:string|null;pending:boolean;
  revision?:{revisionId:string;revisionNumber:number;renderedPngSha256:string;verifiedAt:string};verificationResult:unknown}):string|undefined{
  const visiblePixels=verifiedProblemPixelCounts(input.verificationResult)?.[input.problemId];
  const drawing=rockdevProblemDrawingStatus({pending:input.pending,
    ...(input.revision?{revision:input.revision}:{}),...(visiblePixels!==undefined?{visiblePixels}:{})});
  if(rockdevProblemComplete(input.description??'',drawing))return undefined;
  if(!input.description?.trim())return 'Enter a description before publishing this problem.';
  if(drawing.state==='PENDING')return 'Finish editing and wait for drawing verification before publishing this problem.';
  if(drawing.state==='VERIFIED_EMPTY')return 'Draw visible content on this problem’s own layer before publishing.';
  return 'Verify visible content on this problem’s own layer before publishing.';
}
