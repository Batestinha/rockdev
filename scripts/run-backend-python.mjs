import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {dirname,isAbsolute,resolve} from 'node:path';
const root=resolve(import.meta.dirname,'..');
const {scripts}=JSON.parse(await readFile(resolve(root,'package.json'),'utf8'));
const files=Object.values(scripts).filter(command=>command.startsWith('PYTHONPATH=scripts python3 -m unittest '))
  .flatMap(command=>command.split(' -m unittest ')[1].split(' '));
if(!files.length)throw Error('No Python backend suites registered');
const python=process.env.ROCKDEV_MAP_TEST_PYTHON??'python3';
const run=spawnSync(python,['-c',`
import sys, unittest
suite = unittest.defaultTestLoader.loadTestsFromNames([name.replace('/', '.').removesuffix('.py') for name in sys.argv[1:]])
result = unittest.TextTestRunner(verbosity=1).run(suite)
if result.skipped:
    print('Python qualification rejects skipped tests; install the pinned backend requirements.', file=sys.stderr)
sys.exit(0 if result.wasSuccessful() and not result.skipped else 1)
`,...new Set(files)],{cwd:root,env:{...process.env,PYTHONPATH:resolve(root,'scripts'),
  ...(isAbsolute(python)?{PATH:dirname(python)+':'+process.env.PATH}:{})},stdio:'inherit',timeout:15*60_000});
if(run.error)throw run.error;
process.exitCode=run.status??1;
