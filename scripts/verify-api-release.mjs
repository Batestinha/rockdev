import {spawnSync} from 'node:child_process';

// Exercise the default command in the finished runtime filesystem as its
// unprivileged user. With no database configuration it must reach loadConfig.
const boot = spawnSync(process.execPath, ['services/api/dist/catalog-supervisor.js'], {
  env: {NODE_ENV: 'production'},
  encoding: 'utf8',
  timeout: 15_000,
});

if (boot.error || boot.signal || boot.status !== 1 ||
    !boot.stderr.includes('ZodError') ||
    !boot.stderr.includes('"ROCKDEV_DATABASE_URL_FILE"') ||
    !/\bat loadConfig \(/u.test(boot.stderr)) {
  process.stderr.write(boot.stderr ?? '');
  throw new Error('Rockdev API did not reach configuration validation', {cause: boot.error});
}
console.log('Rockdev API default command reached configuration validation');
