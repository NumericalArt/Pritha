// The pinned CLI emits this link for the operator. Its nested callback belongs
// to Cursor and carries the challenge for the polling CLI on the selected host.
export function cursorVerificationLink(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\s\x00-\x1f\\]/.test(value)) return null;
  try {
    const outer = new URL(value);
    const inner = new URL(outer.searchParams.get('redirect_uri'), outer.origin);
    function matches(url, pathname, parameters) {
      return url.origin === 'https://cursor.com' && url.pathname === pathname && !url.username && !url.password && !url.hash &&
        url.searchParams.size === Object.keys(parameters).length && Object.entries(parameters).every(([key, pattern]) =>
          url.searchParams.getAll(key).length === 1 && pattern.test(url.searchParams.get(key)));
    }
    if (!matches(outer, '/api/auth/login', {redirect_uri:/^(?:https:\/\/cursor\.com)?\/loginDeepControl\?/, force_authkit:/^1$/})) return null;
    return matches(inner, '/loginDeepControl', {
      challenge:/^[a-zA-Z0-9_-]{43}$/, uuid:/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i,
      mode:/^login$/, redirectTarget:/^cli$/, surface:/^grok-build$/, supportsSelectedTeamLogin:/^true$/, signInStarted:/^1$/,
    }) ? outer.href : null;
  } catch { return null; }
}

export function readCursorVerificationLines(stream, onLink, onInvalid) {
  let pending = '', bytes = 0;
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    if (bytes > 65536) return;
    bytes += Buffer.byteLength(chunk);
    if (bytes > 65536) { pending = ''; onInvalid(); return; }
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    for (const line of lines) {
      const value = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
      if (!value.startsWith('https://')) continue;
      const url = cursorVerificationLink(value);
      if (url) onLink(url); else onInvalid();
    }
  });
}
