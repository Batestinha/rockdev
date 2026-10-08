/** Supercluster IDs include the input length and change as pages arrive.
 * Keep renderer identities by shared candidates, not by transient index IDs.
 * A merge retains the largest predecessor; a split retains its largest child.
 * Matching is one-to-one, so two new clusters can never share a marker. */
export class GoogleClusterIdentity {
  private serial=0;
  private memberships=new Map<string,string>();

  reconcile(clusters:readonly {members:readonly string[]}[]):string[]{
    const matches: {index:number;key:string;overlap:number}[]=[];
    for(const [index,cluster] of clusters.entries()){
      const counts=new Map<string,number>();
      for(const id of cluster.members){const key=this.memberships.get(id);if(key)counts.set(key,(counts.get(key)??0)+1);}
      for(const [key,overlap] of counts)matches.push({index,key,overlap});
    }
    matches.sort((a,b)=>b.overlap-a.overlap||a.index-b.index||a.key.localeCompare(b.key));
    const keys: (string|undefined)[]=Array(clusters.length),used=new Set<string>();
    for(const match of matches)if(keys[match.index]===undefined&&!used.has(match.key)){
      keys[match.index]=match.key;used.add(match.key);
    }
    this.memberships.clear();
    return clusters.map((cluster,index)=>{
      const key=keys[index]??`candidate-cluster:${++this.serial}`;
      for(const member of cluster.members)this.memberships.set(member,key);
      return key;
    });
  }

  clear():void {this.memberships.clear();}
}
