import {useId,useMemo,useRef,useState,type FocusEventHandler} from 'react';
import {Input,Typography} from 'antd';
import type {TextAreaRef} from 'antd/es/input/TextArea.js';
import {displayProblemReferences,serializeProblemReferences,editProblemReferenceText,type ProblemReference} from '@topomare/rockexplorer';
import {useLanguage} from './language.js';

export function ProblemDescriptionInput({id,value='',onChange,references=[],disabled=false,required=false,onFocus,onBlur}:{
  id?:string|undefined;value?:string|undefined;onChange?:((value:string)=>void)|undefined;references?:readonly ProblemReference[]|undefined;
  disabled?:boolean;required?:boolean;onFocus?:FocusEventHandler<HTMLTextAreaElement>|undefined;onBlur?:FocusEventHandler<HTMLTextAreaElement>|undefined;
}){
  const {t}=useLanguage(),generatedId=useId(),input=useRef<TextAreaRef>(null),[caret,setCaret]=useState<number|null>(null),[selected,setSelected]=useState(0);
  const display=useMemo(()=>displayProblemReferences(value,references,t('Unavailable problem')),[value,references,t]);
  const match=caret===null?null:/(?:^|\s)@([^\n@]{0,60})$/u.exec(display.text.slice(0,caret));
  const query=match?.[1]??'',start=match&&caret!==null?caret-query.length-1:null;
  const choices=start===null?[]:references.filter(reference=>(reference.name+' '+(reference.number??'')).toLocaleLowerCase().includes(query.toLocaleLowerCase())).slice(0,30);
  const active=Math.min(selected,Math.max(0,choices.length-1)),listId=generatedId+'-references';
  const choose=(reference:ProblemReference)=>{
    if(start===null||caret===null)return;
    const label=reference.name,next=display.text.slice(0,start)+label+' '+display.text.slice(caret);
    const mentions=editProblemReferenceText(display.text,next,display.mentions);
    mentions.push({id:reference.id,start,end:start+label.length});
    onChange?.(serializeProblemReferences(next,mentions));setCaret(null);
    requestAnimationFrame(()=>{input.current?.focus();input.current?.resizableTextArea?.textArea.setSelectionRange(start+label.length+1,start+label.length+1);});
  };
  return <div style={{width:'100%',minWidth:0}}>
    <Typography.Text id={generatedId+'-hint'} type="secondary">{t('Type @ to reference another problem on this boulder.')}</Typography.Text>
    <Input.TextArea aria-describedby={generatedId+'-hint'} ref={input} id={id??generatedId} rows={3} value={display.text} disabled={disabled} required={required} aria-required={required}
      aria-autocomplete="list" aria-controls={choices.length?listId:undefined} aria-activedescendant={choices.length?listId+'-'+active:undefined}
      onFocus={onFocus} onBlur={event=>{setCaret(null);onBlur?.(event);}}
      onSelect={event=>{setCaret(event.currentTarget.selectionStart);setSelected(0);}}
      onChange={event=>{const next=event.target.value;onChange?.(serializeProblemReferences(next,editProblemReferenceText(display.text,next,display.mentions)));setCaret(event.target.selectionStart);setSelected(0);}}
      onKeyDown={event=>{if(event.nativeEvent.isComposing||start===null)return;
        if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setCaret(null);}
        else if(choices.length&&(event.key==='ArrowDown'||event.key==='ArrowUp')){event.preventDefault();setSelected((active+(event.key==='ArrowDown'?1:-1)+choices.length)%choices.length);}
        else if(choices.length&&event.key==='Enter'){event.preventDefault();choose(choices[active]!);}}}/>
    {start!==null?<div id={listId} role="listbox" aria-label={t('Problems on this boulder')} style={{maxHeight:180,overflowY:'auto',border:'1px solid var(--rd-border)',borderRadius:6,marginTop:4}}>
      {choices.length?choices.map((reference,index)=><div key={reference.id} id={listId+'-'+index} role="option" aria-selected={index===active}
        onMouseDown={event=>event.preventDefault()} onClick={()=>choose(reference)}
        style={{padding:'8px 10px',cursor:'pointer',overflowWrap:'anywhere',background:index===active?'var(--rd-surface-raised,rgba(128,128,128,.15))':undefined}}>
        <strong>{reference.number?`${reference.number}. `:''}{reference.name}</strong>{reference.photoLabel?<div>{reference.photoLabel}</div>:null}
      </div>):<div style={{padding:8}}>{t('No matching problems')}</div>}
    </div>:null}
  </div>;
}
