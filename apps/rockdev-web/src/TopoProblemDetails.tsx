import {CHARACTERISTIC_DEFINITIONS} from "@topomare/rockdev-contracts";
import type {CharacteristicKey,CharacteristicMutationValue,CharacteristicReadValue,CharacteristicStars,RockdevTopoLineRecord} from "@topomare/rockdev-contracts";
import {Button,Checkbox,Form,Input,InputNumber,Select,Space,Tag,Typography} from "antd";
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

export function TopoProblemFields({metadataDisabled=false,draft=false}:{metadataDisabled?:boolean;draft?:boolean}){
  const {t}=useLanguage();
  const form=Form.useFormInstance<LineFields>();
  const highball=Form.useWatch("highball",form);
  const tide=Form.useWatch("tideDependent",form);
  const tideHeight=Form.useWatch("tideMaximumHeightMetres",form);
  return <>
    <Form.Item name="problemName" label={t("Problem name (optional)")} rules={[{max:240,whitespace:true}]}><Input autoFocus disabled={metadataDisabled}/></Form.Item>
    <Form.Item name="gradeValue" label={t("Grade (Font)")}><FontGradeSelect disabled={metadataDisabled}/></Form.Item>
    <Form.Item name="description" label={t('Description')} rules={[{required:!draft,max:10000,whitespace:!draft}]}>
      <Input.TextArea rows={3} disabled={metadataDisabled} aria-required="true" required={!draft}/></Form.Item>
    <Typography.Title level={5}>{t("Characteristics")}</Typography.Title>
    <Form.Item name="landing" label={t("Landing")}>
      <Select allowClear options={starOptions.map(option=>({...option}))} placeholder={t("Not recorded")}
        aria-label={t("Landing quality")} popupMatchSelectWidth={false}/>
    </Form.Item>
    <Form.Item name="highball" valuePropName="checked"><Checkbox>{t("Highball")}</Checkbox></Form.Item>
    {highball?<Form.Item name="highballHeightMetres" label={t("Known height (metres)")}
      rules={[{type:"number",min:0.01,max:100}]}><InputNumber min={0.01} max={100} step={0.1}/></Form.Item>:null}
    <Form.Item name="tideDependent" valuePropName="checked"><Checkbox>{t("Tide dependent")}</Checkbox></Form.Item>
    {tide?<>
      <Form.Item name="tideMaximumHeightMetres" label={t("Maximum usable tide height (metres)")}
        rules={[{type:"number",min:0.01,max:20}]}><InputNumber min={0.01} max={20} step={0.1}/></Form.Item>
      {tideHeight?<Form.Item name="tideReferenceStation" label={t("Reference station")}
        rules={[{required:true,whitespace:true,max:240}]}><Input placeholder={t("Cascais")} suffix={t("chart datum")}/></Form.Item>:null}
    </>:null}
  </>;
}

const stars=(value:CharacteristicStars)=>"★".repeat(value);
function characteristicLabel(value:CharacteristicReadValue):string{
  const label=CHARACTERISTIC_DEFINITIONS[value.key as CharacteristicKey].presentation.label;
  if(value.key==="LANDING")return `${stars(value.value.stars)} · ${label.toLowerCase()} · ${value.value.stars} of 3 stars`;
  if(value.key==="HIGHBALL")return value.value.heightMetres?`${label} · ${value.value.heightMetres} m`:label;
  if(value.key==="TIDE_DEPENDENT")return value.value.maximumUsableHeightMetres
    ?`Tide ≤ ${value.value.maximumUsableHeightMetres} m · ${value.value.referenceStation} · chart datum`:label;
  if(value.key==="APPROACH_DISTANCE")return `${stars(value.value.stars)} · ${label.toLowerCase()} · ${Math.round(value.value.distanceMetres)} m · ${value.value.stars} of 3 stars`;
  return `${stars(value.value.stars)} · ${label.toLowerCase()} · ${value.value.stars} of 3 stars`;
}
export function CharacteristicTags({values}:{values:readonly CharacteristicReadValue[]}){
  const {t}=useLanguage();
  if(values.length===0)return <Typography.Text type="secondary">{t("No characteristics recorded")}</Typography.Text>;
  return <Space wrap>{values.map(value=><Tag key={value.key} aria-label={characteristicLabel(value)}>{characteristicLabel(value)}</Tag>)}</Space>;
}

export function TopoProblemDetails({line,onEdit}:{line:RockdevTopoLineRecord;onEdit?:(()=>void)|undefined}){
  const {t}=useLanguage();
  const presentationName=line.problemName?.trim()||`Problem ${line.stableCode}`;
  return <section className="topo-problem-details" aria-label={presentationName}>
    <Space wrap><Typography.Text strong>{presentationName}</Typography.Text>{line.gradeValue?<Tag color="blue">{t("Font {value1}", {value1: line.gradeValue})}</Tag>:null}</Space>
    <Typography.Paragraph className="problem-constraints">{line.description||t("Not recorded")}</Typography.Paragraph>
    <Typography.Text strong>{t("Characteristics")}</Typography.Text>
    <CharacteristicTags values={line.characteristics}/>
    {line.renamePending?<Typography.Text type="secondary">{t("Updating the layer name in Drawpile…")}</Typography.Text>:null}
    {!line.drawpileLayerId?<Typography.Text type="secondary">{t("Preparing the drawing layer…")}</Typography.Text>:null}
    {onEdit?<Button icon={<PenLine size={15}/>} onClick={onEdit}>{t("Edit problem")}</Button>:null}
  </section>;
}
