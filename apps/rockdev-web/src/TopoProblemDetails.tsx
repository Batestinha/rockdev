import { BodyParagraph, BodyText, Button, Checkbox, ComboBox, Field, Heading, Input, InputNumber, Space, useCurrentForm, useFormValue } from "@topomare/ui";
import {ProblemDescriptionInput} from './ProblemDescriptionInput.js';
import type {ProblemReference} from '@topomare/rockexplorer';
import {CharacteristicTags,GradeChip} from '@topomare/rockexplorer';
import {CHARACTERISTIC_DEFINITIONS} from "@topomare/rockdev-contracts";
import type {CharacteristicKey,CharacteristicMutationValue,CharacteristicReadValue,CharacteristicStars,RockdevTopoLineRecord} from "@topomare/rockdev-contracts";

import {PenLine} from "lucide-react";
import {useLanguage} from './language.js';
import {FontGradeSelect} from "./FontGradeSelect.js";

export interface LineFields {
  problemName?:string|undefined;
  gradeValue?:string|undefined;
  description:string;
  landing?:CharacteristicStars|undefined;
  highball?:boolean;
  highballHeightMetres?:number|undefined;
  tideDependent?:boolean;
  tideMaximumHeightMetres?:number|undefined;
  tideReferenceStation?:string|undefined;
}

export function problemMetadataChanged(
  line:Pick<RockdevTopoLineRecord,"problemName"|"gradeValue"|"description">,
  values:LineFields,
):boolean{
  return (line.problemName??"")!==(values.problemName?.trim()??"")||
    (line.gradeValue??"")!==(values.gradeValue?.trim()??"")||
    (line.description??"")!==values.description;
}

type StarCharacteristicKey="LANDING"|"APPROACH_DISTANCE"|"APPROACH_STEEPNESS"|"APPROACH_SAFETY";
export function characteristicStarOptions(key:StarCharacteristicKey){
  const labels=CHARACTERISTIC_DEFINITIONS[key].presentation.starLabels;
  return ([3,2,1] as const).map(value=>({value,
    label:`${"★".repeat(value)} · ${labels[value-1]} · ${value} of 3 stars`}));
}
export const starOptions=characteristicStarOptions("LANDING");

export function problemCharacteristicMutations(values:LineFields):CharacteristicMutationValue[]{
  const result:CharacteristicMutationValue[]=[];
  if(values.landing)result.push({key:"LANDING",valueSchemaVersion:1,value:{stars:values.landing}});
  if(values.highball)result.push({key:"HIGHBALL",valueSchemaVersion:1,
    value:{...(values.highballHeightMetres?{heightMetres:values.highballHeightMetres}:{})}});
  if(values.tideDependent)result.push({key:"TIDE_DEPENDENT",valueSchemaVersion:1,value:{
    ...(values.tideMaximumHeightMetres?{maximumUsableHeightMetres:values.tideMaximumHeightMetres,
      referenceStation:values.tideReferenceStation?.trim(),datum:"CHART_DATUM" as const}:{})}});
  return result.sort((left,right)=>left.key.localeCompare(right.key));
}

export function problemCharacteristicFields(values:readonly CharacteristicReadValue[]):Partial<LineFields>{
  const direct=new Map(values.map(value=>[value.key,value]));
  const landing=direct.get("LANDING"),highball=direct.get("HIGHBALL"),tide=direct.get("TIDE_DEPENDENT");
  return {
    ...(landing?.key==="LANDING"?{landing:landing.value.stars}:{}),
    highball:highball?.key==="HIGHBALL",
    ...(highball?.key==="HIGHBALL"&&highball.value.heightMetres?{highballHeightMetres:highball.value.heightMetres}:{}),
    tideDependent:tide?.key==="TIDE_DEPENDENT",
    ...(tide?.key==="TIDE_DEPENDENT"&&tide.value.maximumUsableHeightMetres?{
      tideMaximumHeightMetres:tide.value.maximumUsableHeightMetres,tideReferenceStation:tide.value.referenceStation}:{}),
  };
}

export function TopoProblemFields({metadataDisabled=false,draft=false,references=[]}:{references?:readonly ProblemReference[]|undefined;metadataDisabled?:boolean;draft?:boolean}){
  const {t}=useLanguage();
  const form=useCurrentForm<LineFields>();
  const highball=useFormValue("highball",form);
  const tide=useFormValue("tideDependent",form);
  const tideHeight=useFormValue("tideMaximumHeightMetres",form);
  return <>
    <Field name="problemName" label={t("Problem name (optional)")} rules={[{max:240,whitespace:true}]}><Input autoFocus disabled={metadataDisabled} /></Field>
    <Field name="gradeValue" label={t("Grade (Font)")}><FontGradeSelect disabled={metadataDisabled}/></Field>
    <Field name="description" label={t('Description')} rules={[{required:!draft,max:10000,whitespace:!draft}]}>
      <ProblemDescriptionInput references={references} disabled={metadataDisabled} required={!draft}/></Field>
    <Heading level={5}>{t("Characteristics")}</Heading>
    <Field name="landing" label={t("Landing")}>
      <ComboBox clearable options={starOptions.map(option=>({...option}))} placeholder={t("Not recorded")} aria-label={t("Landing quality")} menuWidth={false} />
    </Field>
    <Field name="highball" bindChecked><Checkbox>{t("Highball")}</Checkbox></Field>
    {highball?<Field name="highballHeightMetres" label={t("Known height (metres)")} rules={[{type:"number",min:0.01,max:100}]}><InputNumber min={0.01} max={100} step={0.1} /></Field>:null}
    <Field name="tideDependent" bindChecked><Checkbox>{t("Tide dependent")}</Checkbox></Field>
    {tide?<>
      <Field name="tideMaximumHeightMetres" label={t("Maximum usable tide height (metres)")} rules={[{type:"number",min:0.01,max:20}]}><InputNumber min={0.01} max={20} step={0.1} /></Field>
      {tideHeight?<Field name="tideReferenceStation" label={t("Reference station")} rules={[{required:true,whitespace:true,max:240}]}><Input placeholder={t("Cascais")} suffix={t("chart datum")} /></Field>:null}
    </>:null}
  </>;
}

export {CharacteristicTags} from '@topomare/rockexplorer';

export function TopoProblemDetails({line,onEdit}:{line:RockdevTopoLineRecord;onEdit?:(()=>void)|undefined}){
  const {t}=useLanguage();
  const presentationName=line.problemName?.trim()||`Problem ${line.stableCode}`;
  return <section className="topo-problem-details" aria-label={presentationName}>
    <Space wrap><BodyText strong>{presentationName}</BodyText>{line.gradeValue?<GradeChip grade={line.gradeValue}/>:null}</Space>
    <BodyParagraph className="problem-constraints">{line.description||t("Not recorded")}</BodyParagraph>
    <BodyText strong>{t("Characteristics")}</BodyText>
    <CharacteristicTags values={line.characteristics}/>
    {line.renamePending?<BodyText type="secondary">{t("Updating the layer name in Drawpile…")}</BodyText>:null}
    {!line.drawpileLayerId?<BodyText type="secondary">{t("Preparing the drawing layer…")}</BodyText>:null}
    {onEdit?<Button icon={<PenLine size={15}/>} onClick={onEdit}>{t("Edit problem")}</Button>:null}
  </section>;
}
