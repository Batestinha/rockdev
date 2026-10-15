// Keep X11 hover reconciliation from injecting buttonless physical motion into
// a held CDP/WebDriver drag. The dedicated machine uses this real X11 display;
// no extra system package or browser input emulation is required.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const program=String.raw`
import ctypes,ctypes.util,json,sys
x=ctypes.CDLL(ctypes.util.find_library('X11'));P=ctypes.c_void_p;U=ctypes.c_ulong;I=ctypes.c_int
x.XOpenDisplay.argtypes=[ctypes.c_char_p];x.XOpenDisplay.restype=P
x.XDefaultRootWindow.argtypes=[P];x.XDefaultRootWindow.restype=U
x.XDisplayWidth.argtypes=[P,I];x.XDisplayWidth.restype=I;x.XDisplayHeight.argtypes=[P,I];x.XDisplayHeight.restype=I
x.XQueryPointer.argtypes=[P,U,ctypes.POINTER(U),ctypes.POINTER(U),ctypes.POINTER(I),ctypes.POINTER(I),ctypes.POINTER(I),ctypes.POINTER(I),ctypes.POINTER(ctypes.c_uint)]
x.XWarpPointer.argtypes=[P,U,U,I,I,ctypes.c_uint,ctypes.c_uint,I,I];x.XSync.argtypes=[P,I];x.XCloseDisplay.argtypes=[P]
d=x.XOpenDisplay(None);assert d,'Open the documented desktop display';root=x.XDefaultRootWindow(d)
rootret=U();child=U();rx=I();ry=I();wx=I();wy=I();mask=ctypes.c_uint();assert x.XQueryPointer(d,root,ctypes.byref(rootret),ctypes.byref(child),ctypes.byref(rx),ctypes.byref(ry),ctypes.byref(wx),ctypes.byref(wy),ctypes.byref(mask))
state={'x':rx.value,'y':ry.value,'buttonsMask':mask.value,'width':x.XDisplayWidth(d,0),'height':x.XDisplayHeight(d,0)}
if sys.argv[1]=='park':
 assert mask.value&((1<<8)|(1<<9)|(1<<10))==0,'Do not interrupt a physical drag'
 x.XWarpPointer(d,0,root,0,0,0,0,state['width']-2,state['height']-2);x.XSync(d,0);state['parked']=True
elif sys.argv[1]=='restore':
 before=json.loads(sys.argv[2]);unchanged=state['x']==before['width']-2 and state['y']==before['height']-2 and mask.value&((1<<8)|(1<<9)|(1<<10))==0
 if unchanged:x.XWarpPointer(d,0,root,0,0,0,0,before['x'],before['y']);x.XSync(d,0)
 state['restored']=unchanged;state['reason']='Restored task parking'if unchanged else'Preserved subsequent physical input'
x.XCloseDisplay(d);print(json.dumps(state))
`;
export async function parkDesktopPointer(runtime){
 assert(process.platform==='linux'&&process.env.DISPLAY,'Use the documented desktop display');
 const run=(...args)=>JSON.parse(execFileSync('python3',['-c',program,...args],{encoding:'utf8',timeout:10000}));
 const before=run('park');await writeFile(join(runtime,'desktop-pointer.json'),JSON.stringify({before,owner:'browser-regression',removalCondition:'runner finally restores unless later physical input moved it'})+'\n',{flag:'wx',mode:0o600});
 return async()=>{const after=run('restore',JSON.stringify(before));await writeFile(join(runtime,'desktop-pointer-restored.json'),JSON.stringify(after)+'\n');return {before,after};};
}
