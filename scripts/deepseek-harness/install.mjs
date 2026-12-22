import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPrithaRuntimeEnv } from '../lib/env.mjs';
import { resolvePrithaStatePathFrom } from '../lib/paths.mjs';
import { privateStateDirectory } from '../lib/private-state-path.mjs';
import { DSH_VERSION, deepSeekHarnessInstallation } from './profile.mjs';

const version = 'v24.24.0';
const archive = 'node-' + version + '-darwin-arm64';
const archiveHash = 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14';
const lockHash = '4dd95ece0de0df6cc9916c10bd31f3411056e6f41e1ba983591182493404a0ca';
const nodeHash = '83f766c7d54f39f0f8f99bf6ae4364c1db505399c2fb270155d3d975d2789c37';
const packageIntegrity = 'sha512-oFCpk2UMNSwwVECCq7HIbOD7zwg7z9CXkaDKXhUd00AdsE7fG6WFd4P32AN+qmO+uwvloK5QqHMReu1823p37Q==';
const hash = data => createHash('sha256').update(data).digest('hex');
const manifests = fileURLToPath(new URL('./install/',import.meta.url));

async function install(instance) {
  const parent = privateStateDirectory(instance.stateRoot,resolvePrithaStatePathFrom(instance,'private','provider-runtimes','deepseek-harness'));
  const destination = path.join(parent,DSH_VERSION);
  if (existsSync(destination)) return deepSeekHarnessInstallation(instance);
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('This pinned runtime requires an Apple silicon Mac.');
  const lock = readFileSync(path.join(manifests,'package-lock.json'));
  if (hash(lock) !== lockHash || JSON.parse(lock).packages['node_modules/@deepseek-ai/dsh'].integrity !== packageIntegrity)
    throw new Error('The pinned DSH dependency manifest changed.');
  const stage = mkdtempSync(path.join(parent,'.install-'));
  const temp = mkdtempSync(path.join(parent,'.download-'));
  try {
    const response = await fetch('https://nodejs.org/dist/'+version+'/'+archive+'.tar.gz',
      {redirect:'error',signal:AbortSignal.timeout(120000)});
    if (!response.ok) throw new Error('The pinned Node.js distribution could not be downloaded.');
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      if ((bytes += chunk.byteLength) > 160*1024*1024) throw new Error('Unexpected Node.js archive size.');
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks,bytes);
    if (hash(data) !== archiveHash) throw new Error('The Node.js archive checksum changed.');
    const file = path.join(temp,'node.tar.gz');
    writeFileSync(file,data,{mode:0o600});
    const binary = execFileSync('/usr/bin/tar',['-xzOf',file,archive+'/bin/node'],{maxBuffer:180*1024*1024,timeout:60000});
    if (hash(binary) !== nodeHash) throw new Error('The extracted Node.js binary checksum changed.');
    const runtime = path.join(stage,'runtime');
    mkdirSync(runtime,{mode:0o700});
    writeFileSync(path.join(runtime,'node'),binary,{mode:0o700});
    for (const name of ['package.json','package-lock.json']) copyFileSync(path.join(manifests,name),path.join(stage,name));
    execFileSync('npm',['ci','--ignore-scripts','--no-audit','--no-fund','--registry=https://registry.npmjs.org/'],{
      cwd:stage,timeout:300000,stdio:'pipe',env:{HOME:temp,TMPDIR:temp,PATH:runtime+path.delimiter+process.env.PATH,
        npm_config_cache:path.join(temp,'npm-cache'),npm_config_userconfig:path.join(temp,'user.npmrc'),npm_config_globalconfig:path.join(temp,'global.npmrc')}});
    chmodSync(stage,0o700);
    try { renameSync(stage,destination); } catch (error) {
      if (!['EEXIST','ENOTEMPTY'].includes(error.code)) throw error;
    }
    return deepSeekHarnessInstallation(instance);
  } finally { rmSync(stage,{recursive:true,force:true}); rmSync(temp,{recursive:true,force:true}); }
}

try {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.length && args[0] !== '--check') throw new Error('Usage: node scripts/deepseek-harness/install.mjs [--check]');
  const instance = loadPrithaRuntimeEnv({target:{...process.env},pathOnly:true});
  if (args.includes('--check')) deepSeekHarnessInstallation(instance);
  else await install(instance);
  console.log('Verified DeepSeek Harness '+DSH_VERSION+' and Node.js '+version+' for this Pritha instance.');
} catch (error) { console.error(error.status ? 'The runtime installer command failed (status '+error.status+').' : error.message); process.exitCode = 1; }
