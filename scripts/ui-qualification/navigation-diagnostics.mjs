// WebKit exposes some network-console messages through Playwright's pageerror.
// Only classify first-party fetch diagnostics from the outgoing document while
// the test deliberately reloads. WebKit also reports these on ordinary reloads.
// New-page failures and DOM error/unhandledrejection events remain qualification errors.
export function expectedReloadNetworkDiagnostic({engine,stack,navigation,base}) {
  if(engine!=='webkit'||!['reload','navigate'].includes(navigation?.kind)||navigation.committed)return false;
  const match=stack?.split('\n')[0].match(/^Fetch API cannot load (http:\/\/\S+) due to access control checks\.$/u);
  if(!match)return false;
  try{const url=new URL(match[1]);return new URL(navigation.outgoingUrl).origin===base&&url.origin===base&&url.pathname.startsWith('/api/');}
  catch{return false;}
}
