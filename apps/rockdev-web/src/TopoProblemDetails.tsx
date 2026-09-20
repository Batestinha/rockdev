import type {RockdevTopoLineRecord} from "@topomare/rockdev-contracts";
import {Button,Checkbox,Form,Input,InputNumber,Select,Space,Tag,Typography} from "antd";
import {PenLine} from "lucide-react";
export interface LineFields {
  problemName:string;
  gradeValue?:string|undefined;
  description:string;
  fallZone?:1|2|3|undefined;
  crashpadCount?:number|null|undefined;
  sitpadRequired?:boolean;
  sitpadCount?:number|null|undefined;
}
export const fallZoneOptions=[
  {value:1,label:"1 - obstructed and/or not flat"},
  {value:2,label:"2 - some obstructions and/or somewhat flat"},
  {value:3,label:"3 - flat and unobstructed"},
];
const positiveWholeNumber={validator:async (_:unknown,value:unknown)=>{
  if(value != null && value !== "" && (typeof value !== "number" || !Number.isSafeInteger(value) || value<1))
    throw new Error("Enter a whole number of 1 or more");
}};
export function TopoProblemFields(){
  const form=Form.useFormInstance<LineFields>();
  const sitpadRequired=Form.useWatch("sitpadRequired",form);
  return <>
    <Form.Item name="problemName" label="Problem name" rules={[{required:true,max:240,whitespace:true}]}><Input autoFocus /></Form.Item>
    <Form.Item name="gradeValue" label="Grade (Font)" rules={[{max:50}]}><Input placeholder="6B" /></Form.Item>
    <Form.Item name="description" label="Start, top, and other constraints" rules={[{required:true,max:10000,whitespace:true}]}><Input.TextArea rows={3}/></Form.Item>
    <Typography.Title level={5}>Safety</Typography.Title>
    <Form.Item name="fallZone" label="Fall zone" rules={[{required:true,message:"Assess the fall zone"}]}>
      <Select options={fallZoneOptions} placeholder="Select a fall-zone rating" popupMatchSelectWidth={false}/>
    </Form.Item>
    <div className="problem-pad-fields">
      <Form.Item name="crashpadCount" label="Number of crashpads needed" rules={[positiveWholeNumber]}>
        <InputNumber min={1} step={1} max={Number.MAX_SAFE_INTEGER}/>
      </Form.Item>
      <Form.Item name="sitpadRequired" valuePropName="checked" className="problem-sitpad-toggle">
        <Checkbox onChange={event=>{if(!event.target.checked)form.setFieldValue("sitpadCount",undefined);}}>Sitpad required?</Checkbox>
      </Form.Item>
    </div>
    {sitpadRequired?<Form.Item name="sitpadCount" label="Number of sitpads needed" preserve={false}
      rules={[{required:true,message:"Enter the number of sitpads needed"},positiveWholeNumber]}>
      <InputNumber min={1} step={1} max={Number.MAX_SAFE_INTEGER}/>
    </Form.Item>:null}
  </>;
}
export function TopoProblemDetails({line,onEdit}:{line:RockdevTopoLineRecord;onEdit?:(()=>void)|undefined}){
  return <section className="topo-problem-details" aria-label={`Problem ${line.problemName}`}>
    <Space wrap><Typography.Text strong>{line.problemName}</Typography.Text>{line.gradeValue?<Tag color="blue">Font {line.gradeValue}</Tag>:null}</Space>
    <Typography.Text strong>Start, top, and other constraints</Typography.Text>
    <Typography.Paragraph className="problem-constraints">{line.description||"Not recorded"}</Typography.Paragraph>
    <Typography.Text strong>Safety</Typography.Text>
    <dl className="problem-safety">
      <dt>Fall zone</dt><dd>{fallZoneOptions.find(option=>option.value===line.safety?.fallZone)?.label??"Not assessed"}</dd>
      <dt>Number of crashpads needed</dt><dd>{line.safety?.crashpadCount??"Not recorded"}</dd>
      <dt>Sitpad required?</dt><dd>{!line.safety?"Not assessed":line.safety.sitpadCount===null?"No":"Yes"}</dd>
      {line.safety?.sitpadCount!=null?<><dt>Number of sitpads needed</dt><dd>{line.safety.sitpadCount}</dd></>:null}
    </dl>
    {line.renamePending?<Typography.Text type="secondary">Updating the layer name in Drawpile…</Typography.Text>:null}
    {!line.drawpileLayerId?<Typography.Text type="secondary">Preparing the drawing layer…</Typography.Text>:null}
    {onEdit?<Button icon={<PenLine size={15}/>} onClick={onEdit}>Edit problem</Button>:null}
  </section>;
}
