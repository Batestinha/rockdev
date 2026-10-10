import {Resource,type Credit} from 'cesium';

/** Preserve Cesium's normal URL/query inheritance for child tiles, but serve
 * the one already-admitted root from memory. Resource.createIfNeeded clones
 * twice in pinned Cesium 1.146, so an instance-only fetchJson override is NOT
 * sufficient. No global monkey patch and no second root HTTP request. */
export class AdmittedRootResource extends Resource {
  constructor(options:Resource.ConstructorOptions,private admittedUrl:string,private root:object){super(options);}
  override clone(result?:Resource):Resource {
    if(result&&!(result instanceof AdmittedRootResource))throw new Error('An admitted root cannot become an unguarded Resource');
    const target=(result as AdmittedRootResource|undefined)??new AdmittedRootResource({url:this.admittedUrl},this.admittedUrl,this.root);
    target.admittedUrl=this.admittedUrl;target.root=this.root;
    const copy=super.clone(target);
    // Pinned 1.146 Resource.clone(result) omits _credits, unlike clone().
    // Preserve required provider attribution through both engine clones.
    const credits=(this as Resource&{readonly credits?:Credit[]}).credits;
    if(credits)(copy as Resource&{_credits:Credit[]})._credits=credits.slice();
    else delete (copy as Resource&{_credits?:Credit[]})._credits;
    return copy;
  }
  override fetchJson():Promise<any>|undefined {
    const url=new URL(this.url);
    if(url.hostname==='tile.googleapis.com'&&url.pathname==='/v1/3dtiles/root.json'){
      if(this.url!==this.admittedUrl)return Promise.reject(new Error('A new root requires a new admission'));
      return Promise.resolve(structuredClone(this.root));
    }
    return super.fetchJson();
  }
}
