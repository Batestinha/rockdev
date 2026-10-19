import {Tag,type TagProps} from 'antd';

// Ant's custom hexadecimal tag colors always use white text. Several map stage
// colors are too light for that; choose readable ink without changing the map's
// established stage color or historical presentation identity.
export function tagInk(background:string):string|undefined{
  if(!/^#[a-f\d]{6}$/iu.test(background))return;
  const channels=[1,3,5].map(index=>parseInt(background.slice(index,index+2),16)/255)
    .map(value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4);
  const luminance=.2126*channels[0]!+.7152*channels[1]!+.0722*channels[2]!;
  return (luminance+.05)/.05>1.05/(luminance+.05)?'#000000':'#ffffff';
}
export function AccessibleTag({color,style,...props}:TagProps){
  const ink=typeof color==='string'?tagInk(color):undefined;
  return <Tag {...props} {...(color?{color}:{})} style={{...style,...(ink?{color:ink}:{})}}/>;
}
