import { processSnapshot,processTreeExited } from '../neuraldeep/process-snapshot.mjs';

/** A turn may own the CLI and several host tool trees. One exited root is never
 * sufficient evidence for releasing all of that turn's workspace claims. */
export function providerProcessTreesExited(proof,snapshot){
  const rows=snapshot || processSnapshot();
  if(proof?.kind==='direct-agent-processes'){
    if(proof.version!==1 || !Array.isArray(proof.commands) || proof.commands.length>128 || !proof.owner ||
      proof.owner.kind!==undefined && proof.owner.kind!=='direct-http-owner')return false;
    return providerProcessTreesExited(proof.owner,rows) && proof.commands.every(tree=>processTreeExited(tree,rows));
  }
  if(proof?.kind==='direct-http-owner'){
    return proof.version===1 && Number.isSafeInteger(proof.pid) && proof.pid>0 && typeof proof.started==='string' && proof.started.length>0
      && !rows.some(row=>row.pid===proof.pid && row.started===proof.started && !row.state.startsWith('Z'));
  }
  if(proof?.kind!=='provider-process-set')return processTreeExited(proof,rows);
  if(proof.version!==1 || !Array.isArray(proof.trees) || proof.trees.length<1 || proof.trees.length>129 || !proof.trees.some(row=>row.id==='cli')
      || new Set(proof.trees.map(row=>row.id)).size!==proof.trees.length)return false;
  return proof.trees.every(row=>typeof row.id==='string' && processTreeExited(row.evidence,rows));
}
