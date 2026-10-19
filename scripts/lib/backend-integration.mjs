import {readdir} from 'node:fs/promises';
import {basename, join} from 'node:path';

// Walk every service, including workers whose tests live beside their source.
async function collectFixtures(root,roots,accept) {
  const found=[];
  async function walk(relative) {
    for(const entry of await readdir(join(root,relative),{withFileTypes:true})) {
      if(['node_modules','dist','.git','coverage'].includes(entry.name)) continue;
      const path=join(relative,entry.name);
      if(entry.isDirectory()) await walk(path);
      else if(entry.isFile()&&accept(entry.name)) found.push(path);
    }
  }
  for(const relative of roots) await walk(relative);
  return found.sort();
}
export async function discoverIntegrationFixtures(root) {
  const found=await collectFixtures(root,['services','scripts/test'],name=>/\.(?:integration|postgis)\.test\.(?:[cm]?js|tsx?)$/.test(name));
  if(!found.length) throw Error('No backend integration fixtures discovered');
  return found;
}

export async function discoverUnitFixtures(root) {
  return collectFixtures(root,['services','packages'],name=>/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(name)&&
    !/\.(?:integration|postgis)\.test\./.test(name));
}

export function selectIntegrationFixtures(fixtures,filter,requireFull=false) {
  if(!filter) return fixtures;
  if(requireFull) throw Error('Full qualification forbids a fixture filter');
  const selected=new Set();
  for(const requested of filter.split(',').map(value=>value.trim())) {
    const matches=fixtures.filter(file=>file===requested||basename(file)===requested);
    if(matches.length!==1) throw Error(`Fixture filter must match exactly one file: ${requested}`);
    selected.add(matches[0]);
  }
  return fixtures.filter(file=>selected.has(file));
}

export function verifyIntegrationReport(report) {
  const assertions=report.testResults?.flatMap(suite=>suite.assertionResults??[])??[];
  if(report.success!==true||!assertions.length||report.numTotalTests!==assertions.length||
    report.numPassedTests!==assertions.length||report.numFailedTests!==0||
    report.numPendingTests!==0||(report.numTodoTests??0)!==0||
    report.testResults.some(suite=>suite.status!=='passed')||
    assertions.some(test=>test.status!=='passed')) {
    throw Error('Qualification requires nonempty reports with every test passed; skips/todos are failures');
  }
  return assertions.length;
}

export function isolatedDatabaseUrl(env=process.env) {
  const url=new URL(env.ROCKDEV_TEST_DATABASE_URL??'invalid:');
  if(env.ROCKDEV_INTEGRATION_ISOLATED!=='1'||url.protocol!=='postgresql:'||
    url.hostname!=='127.0.0.1'||url.port!==env.ROCKDEV_TEST_DATABASE_PORT||
    !/^[1-9][0-9]{3,4}$/.test(url.port)||url.pathname!=='/rockdev'||
    url.username!=='rockdev_owner'||url.password!=='rockdev-integration-password-only-0001') {
    throw Error('The owned, disposable backend integration database is required');
  }
  return url;
}
