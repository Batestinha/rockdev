import {readFile} from 'node:fs/promises';

// The upstream OSRM fixture is in Tallinn, outside the workspace's Portugal
// camera bounds. Relocate only its synthetic geometry, preserving local metres,
// so browser navigation checks can observe the real camera and marker.
export async function navigationPortugalFixture(){
  const fixture=JSON.parse(await readFile('apps/rockdev-web/test/fixtures/navigation/valhalla-osrm.json','utf8'));
  const origin=fixture.waypoints[0].location,target=[-9.15,38.75];
  const longitudeScale=Math.cos(origin[1]*Math.PI/180)/Math.cos(target[1]*Math.PI/180);
  const point=([lng,lat])=>[Number((target[0]+(lng-origin[0])*longitudeScale).toFixed(6)),Number((target[1]+lat-origin[1]).toFixed(6))];
  const geometry=encoded=>{
    let offset=0,lat=0,lng=0,previousLat=0,previousLng=0,result='';
    const read=()=>{
      let value=0,shift=0,byte;
      do{byte=encoded.charCodeAt(offset++)-63;value|=(byte&31)<<shift;shift+=5;}while(byte>=32);
      return value&1?~(value>>>1):value>>>1;
    };
    const write=delta=>{
      let value=delta<0?~(delta<<1):delta<<1;
      while(value>=32){result+=String.fromCharCode((value&31|32)+63);value>>>=5;}
      result+=String.fromCharCode(value+63);
    };
    while(offset<encoded.length){
      lat+=read();lng+=read();const [x,y]=point([lng/1e6,lat/1e6]);
      const nextLat=Math.round(y*1e6),nextLng=Math.round(x*1e6);
      write(nextLat-previousLat);write(nextLng-previousLng);previousLat=nextLat;previousLng=nextLng;
    }
    return result;
  };
  const visit=(value,key)=>{
    if(key==='location'&&Array.isArray(value))return point(value);
    if(key==='geometry'&&typeof value==='string')return geometry(value);
    if(Array.isArray(value))return value.map(item=>visit(item));
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,visit(item,key)]));
    return value;
  };
  return visit(fixture);
}
