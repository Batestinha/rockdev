/** A cached shell must carry the same isolation policy as a fresh document. */
export function isolatedAppResponse(response:Response):Response{
  if(response.status<200||response.status>599)return response;
  const headers=new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy','same-origin');
  headers.set('Cross-Origin-Embedder-Policy','require-corp');
  headers.set('Cross-Origin-Resource-Policy','same-origin');
  headers.set('Permissions-Policy','cross-origin-isolated=(self "https://rockdevdraw.topomare.de")');
  headers.delete('content-length');headers.delete('content-encoding');
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
