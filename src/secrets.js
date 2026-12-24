// A map is a file that people send around, and it holds the text of everything on it. What looks like
// a password file stays out of it, also when git tracks it.

// .env.example, sample.env and secrets.template.yaml hold none; .env.dist.local may.
const WORD = '(example|sample|template|tmpl|dist|defaults?|schema)';
const EXAMPLE = new RegExp(`^\\.?${WORD}[._-]|[._-]${WORD}(\\.(?!local$)\\w+)?$|\\.d\\.ts$`, 'i');
const TEXTS = '(ya?ml|json|toml|ini|cfg|conf|txt|xml|properties)';
const ALWAYS = new RegExp(
  `^(?:${[
    '\\.env(rc)?(\\..+)?', // .env, .env.local, .envrc
    '.+\\.env', // prod.env
    'id_(rsa|dsa|ecdsa|ed25519)(_sk)?',
    '.+\\.(pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg|ovpn|mobileprovision)',
    '\\.(netrc|npmrc|pypirc|pgpass|htpasswd|git-credentials|dockercfg|my\\.cnf|s3cfg|boto)',
    '_netrc|\\.?htpasswd|kubeconfig(\\.ya?ml)?',
    'service[-_]?account.*\\.json|client_secret.*\\.json|google-services\\.json',
    '.+\\.(tfvars|tfstate)(\\..+)?',
  ].join('|')})$`,
  'i',
);
/** db-secrets.yaml, secrets.prod.json, passwords.txt */
const SOMETIMES = new RegExp(`^(.+[._-])?(secrets?|credentials?|passwords?|passwd)([._-]\\w+)?\\.${TEXTS}$`, 'i');
// There a file of that name is about secrets: a chart without its values, a workflow, a translation.
const ABOUT = /(^|\/)(templates?|workflows|i18n|locales?|lang|translations?|schemas?|docs?)\//i;
const PLACE = /(^|\/)\.(ssh|gnupg|kube|azure)\/|(^|\/)\.(aws\/(credentials|config)|docker\/config\.json)$/;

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
const SET =
  /(#\s{0,9}define\s{1,20}\w{1,60}|(ssid|pass|pwd|token|key|secret)\w{0,40})\s{0,20}(\[\w{0,20}\]\s{0,20})?=?\s{0,20}"[^"\n]/i;

/** By what is in it. Programs have keys in their tests and name them all the time, so little is asked of them. */
export function isSecretText(file, src, isProgram) {
  return isProgram ? SKETCH.test(file) && SET.test(src) : KEY.test(src) || OTHER_KEYS.test(src);
}
