// A map is a file that people send around, and it holds the text of everything on it. What looks like
// a password file stays out of it, also when git tracks it.

// .env.example, sample.env and secrets.template.yaml hold none; .env.dist.local may.
const WORD = '(example|sample|template|tmpl|dist|defaults?|schema)';
const EXAMPLE = new RegExp(`^\\.?(example|sample|template|tmpl)[._-]|[._-]${WORD}(\\.(?!local$)\\w+)?$|\\.d\\.ts$`, 'i');
const TEXTS = '(ya?ml|json|toml|ini|cfg|conf|txt|xml|properties)';
const ALWAYS = new RegExp(
  `^(?:${[
    '\\.env(rc)?(\\..+)?', // .env, .env.local, .envrc
    '.+\\.env', // prod.env
    'id_(rsa|dsa|ecdsa|ed25519)(_sk)?',
    '.+\\.(pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg|ovpn|mobileprovision)',
    '\\.(netrc|npmrc|pypirc|pgpass|htpasswd|git-credentials|dockercfg|my\\.cnf|s3cfg|boto)',
    '_netrc|\\.?htpasswd|kubeconfig(\\.ya?ml)?',
    'service[-_]?account.*\\.json|client[-_]?secret.*\\.json|google-services\\.json',
    '(.+[._-])?tokens?\\.txt',
    '.+\\.(tfvars|tfstate)(\\..+)?',
  ].join('|')})$`,
  'i',
);
/** db-secrets.yaml, secrets.prod-eu.json, passwords.txt */
const SOMETIMES = new RegExp(`^(.+[._-])?(secrets?|credentials?|passwords?|passwd)([._-][a-z\\d]+)*\\.${TEXTS}$`, 'i');
// There a file of that name is about secrets: a chart without its values, a workflow, a translation.
const ABOUT = /(^|\/)(templates?|workflows|i18n|locales?|lang|translations?|schemas?|docs?)\//i;
const PLACE = new RegExp(
  [
    '(^|/)\\.(ssh|gnupg|kube)/',
    '(^|/)\\.(aws/(credentials|config)|docker/config\\.json)$',
    '(^|/)\\.azure/(accessTokens|azureProfile|msal_\\w+|service_principal_\\w+)\\.\\w+$', // .azure also holds pipelines
  ].join('|'),
);

/** By its path alone, before it is read. */
export function isSecretPath(file) {
  const base = file.slice(file.lastIndexOf('/') + 1);
  if (PLACE.test(file)) return true;
  return !EXAMPLE.test(base) && (ALWAYS.test(base) || (SOMETIMES.test(base) && !ABOUT.test(file)));
}

// The key itself has to follow: a manual may well name the line that it begins with.
const KEY = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,300}?[\w+/]{40}/;
const OTHER_KEYS = /---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----|^PuTTY-User-Key-File-|\bAGE-SECRET-KEY-1\w{20}/m;
// Where a sketch keeps the password of the Wi-Fi. gRPC has a credentials.h too, about the idea of them.
const SKETCH = /(^|[/_])(secrets|credentials)\.(h|hpp|ino)$/i;
// And as Kubernetes has it, in base64: -----BEGIN P, or R, E, O, D.
const WRAPPED = /LS0tLS1CRUdJTi[\w+/=]{60,2000}/g;
const isWrapped = (src) => [...src.matchAll(WRAPPED)].some(([text]) => KEY.test(Buffer.from(text, 'base64').toString('latin1')));
const PROGRAM = /\.(rb|php|cs|kts?|swift|zig|lua|ps1|scala|pl)$/i; // without a parser here, yet programs
const SET =
  /(#\s{0,9}define\s{1,20}\w{1,60}\s{1,20}|(ssid|pass|pwd|token|key|secret)\w{0,40}\s{0,20}(\[\w{0,20}\]\s{0,20})?=\s{0,20})"[^"\n]/i;

/** By what is in it. Programs have keys in their tests and name them all the time, so little is asked of them. */
export function isSecretText(file, src, isProgram) {
  if (isProgram || PROGRAM.test(file)) return SKETCH.test(file) && SET.test(src);
  return KEY.test(src) || OTHER_KEYS.test(src) || isWrapped(src);
}

// Keys that one can tell by their looks, whatever stands around them.
const TOKENS = [
  /\bA[KS]IA[0-9A-Z]{16}\b/g, // Amazon
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_\w{60,}\b/g,
  /\bglpat-[\w-]{20,}\b/g,
  /\bxox[abeoprs]-[\w-]{20,}\b/g, // Slack
  /\bAIza[\w-]{35}(?![\w-])/g, // Google
  /\b[sr]k_live_[A-Za-z0-9]{20,}\b/g, // Stripe
  /\bnpm_[A-Za-z0-9]{36}\b/g,
];
/** XXXXXXXX and AKIAIOSFODNN7EXAMPLE stand for a key in a manual. */
const isMadeUp = (token) => /example|x{6}|0{6}|1234567/i.test(token) || new Set(token.slice(4)).size < 8;

/**
 * Lines, from 1, that seem to hold a key. Of files that are on the map: a program with a key in it is still a program,
 * so it is not left out, but whoever sends the map around should know.
 */
export function linesWithKeys(src) {
  const at = TOKENS.flatMap((shape) => [...src.matchAll(shape)].filter(([token]) => !isMadeUp(token)).map((m) => m.index));
  for (const block of src.matchAll(new RegExp(KEY.source, `${KEY.flags}g`))) at.push(block.index);
  const lines = new Set();
  let [line, from] = [1, 0];
  for (const i of at.sort((a, b) => a - b)) {
    for (let end = src.indexOf('\n', from); end >= 0 && end < i; end = src.indexOf('\n', from)) {
      from = end + 1;
      line++;
    }
    lines.add(line);
  }
  return [...lines];
}
