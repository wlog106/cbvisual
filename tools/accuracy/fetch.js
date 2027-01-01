// Downloads for the accuracy tools: pinned, and checked against a hash before anything is done with them.
import { createHash } from 'node:crypto';

/** A registry that is asked too often says so (429), and for how long: then it is waited for, and not hurried. */
export async function get(url, pause = 2000) {
  for (let left = 6; ; left--) {
    const r = await fetch(url).catch((e) => ({ ok: false, status: e.message }));
    if (r.ok) return Buffer.from(await r.arrayBuffer());
    if (!left || r.status === 404) throw new Error(`${url}: ${r.status}`);
    const asked = Number(r.headers?.get('retry-after')) * 1000 || 0;
    await new Promise((done) => setTimeout(done, Math.min(60_000, Math.max(asked, pause))));
    pause *= 2;
  }
}
export function verify(what, data, sha256) {
  const hash = createHash('sha256').update(data).digest('hex');
  if (hash !== sha256) throw new Error(`${what} has changed: ${hash}`);
  return data;
}
