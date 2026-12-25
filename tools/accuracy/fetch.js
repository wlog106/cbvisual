// Downloads for the accuracy tools: pinned, and checked against a hash before anything is done with them.
import { createHash } from 'node:crypto';

export async function get(url) {
  for (let left = 3; ; left--) {
    const r = await fetch(url).catch((e) => ({ ok: false, status: e.message }));
    if (r.ok) return Buffer.from(await r.arrayBuffer());
    if (!left) throw new Error(`${url}: ${r.status}`);
    await new Promise((done) => setTimeout(done, 2000));
  }
}
export function verify(what, data, sha256) {
  const hash = createHash('sha256').update(data).digest('hex');
  if (hash !== sha256) throw new Error(`${what} has changed: ${hash}`);
  return data;
}
