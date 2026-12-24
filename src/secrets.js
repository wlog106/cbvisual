// A map is a file that people send around, and it holds the text of everything on it. What looks like
// a password file stays out of it, also when git tracks it.

const EXAMPLE = /(^|[._-])(example|sample|template|tmpl|dist|defaults?|schema)([._-]|$)/i;
const NAMES = new RegExp(
  [
    '\\.env(rc)?(\\..+)?', // .env, .env.local, .envrc
    '.+\\.env', // prod.env
    'id_(rsa|dsa|ecdsa|ed25519)(_sk)?',
    '.+\\.(pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg|ovpn|mobileprovision)',
    '\\.(netrc|npmrc|pypirc|pgpass|htpasswd|git-credentials|dockercfg|my\\.cnf|s3cfg|boto)',
    '_netrc|\\.?htpasswd|kubeconfig|master\\.key',
    '(.+[._-])?(secrets?|credentials?)\\.(ya?ml|json|toml|ini|cfg|conf|txt|xml|properties|sql)',
    '(arduino_|wifi_|my_)?(secrets|credentials)\\.(h|hpp|ino)', // where a sketch keeps the password of the Wi-Fi
    'service[-_]?account.*\\.json|client_secret.*\\.json|google-services\\.json',
    '.+\\.(tfvars|tfstate)(\\..+)?',
  ].join('|'),
  'i',
);
const IS_NAME = new RegExp(`^(?:${NAMES.source})$`, 'i');
const PLACE = /(^|\/)\.(ssh|gnupg)\/|(^|\/)\.(aws\/(credentials|config)|kube\/config|docker\/config\.json)$/;
const KEY = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;

/** By its path alone, before it is read. */
export function isSecretPath(file) {
  const base = file.slice(file.lastIndexOf('/') + 1);
  return PLACE.test(file) || (IS_NAME.test(base) && !EXAMPLE.test(base));
}

/** Whether a text that is no program holds a private key. Programs do in their tests, and name keys all the time. */
export const holdsKey = (src) => KEY.test(src);
