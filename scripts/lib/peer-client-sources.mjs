import {readFileSync} from 'node:fs';

// The peer client a caller agent gets, kept apart from the five model client
// sources in child-model-sources.mjs: those are hash-bound into every model
// verifier and must not change when delegation does.
//
// Literal asset URLs are required here: the production bundler cannot resolve a
// variable file name relative to import.meta.url. Every listed file may import
// only Node built-ins or another listed file, so the copy in a child project is
// complete.
const sources = [
  ['scripts/lib/peer-client.mjs', new URL('./peer-client.mjs', import.meta.url)],
];

export function peerClientSourceFiles() {
  return sources.map(([path, url]) => ({path, content: readFileSync(url, 'utf8')}));
}
