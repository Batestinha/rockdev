// WebKit exposes some network-console messages through Playwright's pageerror.
// Only classify first-party fetch diagnostics from the outgoing document while
// the test deliberately reloads. WebKit also reports these on ordinary reloads.
// New-page failures and DOM error/unhandledrejection events remain qualification errors.
export function expectedReloadNetworkDiagnostic({engine,stack,navigation,base,mapResources=false}) {
  // WebKit reports the outgoing document's cancelled requests on reload, navigate and an explicit goto between
  // app pages alike; first loads (outgoing about:blank or another origin) stay errors below.
  if(engine!=='webkit'||!['reload','navigate','goto'].includes(navigation?.kind)||navigation.committed)return false;
  const match=stack?.split('\n')[0].match(/^(?:Fetch API cannot load|Cannot load) ((?:https?:|blob:)\S+) due to access control checks\.$/u);
  if(!match)return false;
  try{const url=new URL(match[1]);if(new URL(navigation.outgoingUrl).origin!==base)return false;
    return url.origin===base&&url.pathname.startsWith('/api/')||mapResources&&(
      url.protocol==='blob:'&&url.origin===base&&/\/[a-f0-9-]{36}$/u.test(url.pathname)||
      url.origin==='https://browser-fixture.invalid'&&/^\/tiles\/\d+\/\d+\/\d+\.png$/u.test(url.pathname));}
  catch{return false;}
}
