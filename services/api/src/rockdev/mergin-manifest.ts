/** Match the pinned Mergin/Python Unicode scalar ordering, independently of locale. */
export function compareMerginManifestPaths(left: string, right: string): number {
  const a=left[Symbol.iterator](),b=right[Symbol.iterator]();
  while(true) {
    const x=a.next(),y=b.next();
    if(x.done||y.done)return x.done?(y.done?0:-1):1;
    const difference=x.value.codePointAt(0)!-y.value.codePointAt(0)!;
    if(difference!==0)return difference<0?-1:1;
  }
}
