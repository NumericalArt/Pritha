import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants, createReadStream, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {atomicWriteFile} from '../lib/atomic-file.mjs';
import {privateStateFile} from '../lib/private-state-path.mjs';
import {localRuntimeDirectory} from './local-server-registry.mjs';

// Reviewed macOS 26/27 release and mlx-community snapshot. The model executes
// its own tokenizer. A different release or snapshot needs its own review.
export const OMLX_MODEL = 'Qwen4-35B-A3B-oQ4e-mtp';
const revision = 'b2ba2a33a33b9885ec2795ad418bcf54735499d1';
const manifestSha = 'ec8997bf15d853f9a5462ac189dac042af73e3f67ac36c5d88a23e26e8515053';
const requirement = '=anchor apple generic and identifier "app.omlx" and certificate leaf[subject.OU] = "PSK5Q5T46L" and (cdhash H"750cf06523bbd4cbbbe7cf4452e3572c5a422761" or cdhash H"a99fdffbde2a8a3e9cf490d2e8bb5ac3bdedc87c")';
const args = ['serve', '--base-path', '.', '--model-dir', 'models', '--host', '127.0.0.1',
  '--port', '{port}', '--max-concurrent-requests', '1', '--memory-guard', 'balanced', '--no-cache', '--headless'];
const model = {id:OMLX_MODEL, tools:true, responses:false, contextTokens:32768, outputTokens:1024, efforts:['default']};
const invalid = () => Object.assign(new Error('The reviewed oMLX installation or model snapshot does not match.'), {code:'provider_local_installation_changed'});
const execute = promisify(execFile);

export function omlxConfiguration({app, modelDir, manifest, endpoint}) {
  const bundle = realpathSync(app), weights = realpathSync(modelDir);
  if (path.basename(bundle) !== 'oMLX.app' || path.basename(weights) !== OMLX_MODEL) throw invalid();
  return {schema:1, endpoint, command:path.join(bundle,'Contents/MacOS/omlx-cli'),
    args:[...args], readRoots:[bundle,weights], environment:{}, model:{...model},
    omlxSnapshot:realpathSync(manifest)};
}

export function validateOmlxShape(config) {
  if (typeof config.omlxSnapshot !== 'string' || !path.isAbsolute(config.omlxSnapshot) || config.readRoots.length !== 2) throw invalid();
  const exact = omlxConfiguration({app:config.readRoots[0], modelDir:config.readRoots[1], manifest:config.omlxSnapshot, endpoint:config.endpoint});
  if (config.command !== exact.command || JSON.stringify(config.args) !== JSON.stringify(args) ||
      JSON.stringify(config.model) !== JSON.stringify(model) || Object.keys(config.environment).length) throw invalid();
  return exact.omlxSnapshot;
}

function snapshotFiles(config) {
  const info = lstatSync(config.omlxSnapshot);
  if (!info.isFile() || info.size > 32000) throw invalid();
  const bytes = readFileSync(config.omlxSnapshot);
  if (createHash('sha256').update(bytes).digest('hex') !== manifestSha) throw invalid();
  const snapshot = JSON.parse(bytes);
  if (snapshot.rev !== revision || snapshot.repo !== 'mlx-community/'+OMLX_MODEL) throw invalid();
  const directory = config.readRoots[1];
  if (readdirSync(directory).sort().join('\n') !== snapshot.files.map(f=>f.path).sort().join('\n')) throw invalid();
  return snapshot.files.map(entry => {
    const file = path.join(directory,entry.path), stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== entry.size) throw invalid();
    return {...entry, file};
  });
}

function fileStamp(file) {
  const {dev,ino,size,ctimeNs,mtimeNs}=lstatSync(file,{bigint:true});
  return [dev,ino,size,ctimeNs,mtimeNs].join('/');
}
export async function verifyOmlxInstallation(config, {root,stateRoot,full=false}={}) {
  validateOmlxShape(config);
  try {
    // Nested executables have their own identifiers and CodeDirectory hashes.
    // Validate the sealed tree, then match the outer app's reviewed identity.
    await execute('/usr/bin/codesign',['--verify','--deep','--strict',config.readRoots[0]],{timeout:30000});
    await execute('/usr/bin/codesign',['--verify','--strict','-R',requirement,config.readRoots[0]],{timeout:30000});
    const receipt=stateRoot && privateStateFile(stateRoot,path.join(localRuntimeDirectory({root,stateRoot}),'omlx-integrity.json'));
    let known={};
    if(receipt && !full){
      try{
        const info=lstatSync(receipt);
        if(info.uid===process.getuid() && !(info.mode&0o077) && info.size<16000){
          const previous=JSON.parse(readFileSync(receipt,'utf8'));
          if(previous.manifest===manifestSha && previous.directory===config.readRoots[1])known=previous.weights || {};
        }
      }catch(error){if(error.code!=='ENOENT' && !(error instanceof SyntaxError))throw error;}
    }
    const weights={};
    for (const entry of snapshotFiles(config)) {
      const stamp=fileStamp(entry.file);
      if(entry.path.endsWith('.safetensors')){
        weights[entry.path]=stamp;
        if(!full && known[entry.path]===stamp)continue;
      }
      const digest = createHash(entry.sha256 ? 'sha256' : 'sha1');
      if (!entry.sha256) digest.update('blob '+entry.size+'\0');
      for await (const chunk of createReadStream(entry.file,{flags:constants.O_RDONLY|constants.O_NOFOLLOW})) digest.update(chunk);
      if (digest.digest('hex') !== (entry.sha256 || entry.oid) || fileStamp(entry.file)!==stamp) throw invalid();
    }
    if(receipt && (full || JSON.stringify(weights)!==JSON.stringify(known)))atomicWriteFile(receipt,JSON.stringify({manifest:manifestSha,directory:config.readRoots[1],weights})+'\n');
  } catch { throw invalid(); }
}

export function prepareOmlxScratch(config, scratch) {
  const models = path.join(scratch,'models');
  mkdirSync(models,{mode:0o700});
  symlinkSync(config.readRoots[1],path.join(models,OMLX_MODEL));
  const preset = {trust_remote_code:true, mtp_enabled:true, qwen4_ple_ssd_offload:true,
    max_context_window:32768, enable_thinking:false, chat_template_kwargs:{enable_thinking:false, reasoning_effort:'off'}};
  writeFileSync(path.join(scratch,'model_settings.json'),JSON.stringify({version:4,models:{[OMLX_MODEL]:preset}}),{flag:'wx',mode:0o600});
  return {HF_HOME:path.join(scratch,'hf'), HF_HUB_DISABLE_TELEMETRY:'1', OMLX_BASE_PATH:scratch};
}
