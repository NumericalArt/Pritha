import {randomBytes,createHash,timingSafeEqual} from "node:crypto";
import path from "node:path";
import {privateStateFile} from "./private-state-path.mjs";
import {readBoundedRegularFile} from "./safe-file-read.mjs";
import {atomicWriteFile} from "./atomic-file.mjs";
import { resolvePrithaStatePathFrom } from "./paths.mjs";
const digest=value=>createHash("sha256").update(value).digest();
function fileFor(root,stateRoot,create){return privateStateFile(stateRoot,resolvePrithaStatePathFrom({root,stateRoot},"private","operator","browser-session.json"),{createDirectory:create});}
// Called only by the local operator CLI. Minting a new session expires its predecessor.
export function openOperatorSession(stateRoot,root) {
  const credential=randomBytes(32).toString("base64url"),expiresAt=Date.now()+3600000;
  atomicWriteFile(fileFor(root,stateRoot,true),JSON.stringify({hash:digest(credential).toString("hex"),expiresAt}));
  return {credential,expiresAt:new Date(expiresAt).toISOString()};
}
export function hasOperatorSession(stateRoot,authorization,root){
  const token=/^Operator ([A-Za-z0-9_-]{43})$/.exec(authorization || "")?.[1];
  if(!token)return false;
  try {
    const file=fileFor(root,stateRoot,false);
    if(!file)return false;
    const value=JSON.parse(readBoundedRegularFile(file,{allowedRoots:[path.dirname(file)],maxBytes:512}).text);
    return Number.isSafeInteger(value.expiresAt) && Date.now()<value.expiresAt && /^[a-f0-9]{64}$/.test(value.hash) && timingSafeEqual(digest(token),Buffer.from(value.hash,"hex"));
  }catch{return false;}
}
