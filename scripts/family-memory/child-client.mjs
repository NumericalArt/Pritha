import { pathToFileURL } from 'node:url';

/** Call the host dictionary selected by this child's Contract. The host chooses
 * the actor, dictionary and role; none of them is part of the request body. */
export async function familyMemory(request, env = process.env) {
  const url = env.PRITHA_FAMILY_MEMORY_URL || '';
  const token = env.PRITHA_FAMILY_MEMORY_TOKEN;
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/api\/family-memory$/.test(url) || !token) {
    throw Object.assign(new Error('family_not_connected'), { code: 'family_not_connected' });
  }
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(request) });
  const result = await response.json();
  if (!response.ok) {
    const code = /^family_[a-z_]+$/.test(result.error) ? result.error : 'family_unavailable';
    throw Object.assign(new Error(code), { code, currentRevision: result.currentRevision });
  }
  return result;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of process.stdin) {
      if ((size += chunk.length) > 16384) throw new Error('family_input_invalid');
      chunks.push(chunk);
    }
    console.log(JSON.stringify(await familyMemory(JSON.parse(Buffer.concat(chunks).toString('utf8')))));
  } catch (error) {
    console.error(JSON.stringify({ error: error.code?.startsWith('family_') ? error.code : 'family_request_failed', currentRevision: error.currentRevision }));
    process.exitCode = 1;
  }
}
