// Method names that say nothing about who owns them. When the type of a receiver is not known, a
// name may still settle it, if only one class of the repository has a member of that name; but
// not when half the world's libraries have one too.
export const COMMON = new Set(
  (
    'get set add put push read write open close init start stop send recv next iter find size length clear reset update ' +
    'delete remove insert append create load save parse print format encode decode string value keys items values copy ' +
    'clone from into build test name type data then map filter reduce join split trim replace match exec call apply bind ' +
    'toString equals hashCode main log info warn warning error debug trace emit once off on run abort cancel pause ' +
    'resume destroy dispose connect disconnect render show hide click focus blur submit fetch request response text json'
  ).split(' '),
);

const js = new Set(
  [
    Array,
    ArrayBuffer,
    BigInt,
    DataView,
    Date,
    Error,
    Function,
    Intl.DateTimeFormat,
    Map,
    Number,
    Object,
    Promise,
    Proxy,
    Reflect,
    RegExp,
    Set,
    String,
    Symbol,
    Uint8Array,
    WeakMap,
    WeakRef,
    AbortController,
    AbortSignal,
    Blob,
    Event,
    EventTarget,
    FormData,
    Headers,
    ReadableStream,
    Request,
    Response,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
  ].flatMap((t) => [...Object.getOwnPropertyNames(t), ...Object.getOwnPropertyNames(t.prototype || {})]),
);
for (const n of (
  'removeListener addListener removeAllListeners listenerCount appendChild removeChild insertBefore querySelector ' +
  'querySelectorAll getAttribute setAttribute removeAttribute hasAttribute createElement preventDefault stopPropagation ' +
  'getBoundingClientRect assert ok deepEqual strictEqual end pipe unpipe setEncoding'
).split(' '))
  js.add(n);

const py = new Set(
  (
    'capitalize casefold center count endswith expandtabs index isalnum isalpha isascii isdecimal isdigit isidentifier ' +
    'islower isnumeric isprintable isspace istitle isupper ljust lower lstrip maketrans partition removeprefix ' +
    'removesuffix rfind rindex rjust rpartition rsplit rstrip splitlines startswith strip swapcase title translate upper ' +
    'zfill extend insert pop reverse sort fromkeys popitem setdefault difference discard intersection isdisjoint ' +
    'issubset issuperset union fromhex hex group groups groupdict span search fullmatch finditer findall sub resolve ' +
    'exists parent parts suffix stem closed readline readlines seek tell truncate flush writelines fileno isatty readable ' +
    'writable seekable exception critical port hostname username password result done set_result set_exception throw args ' +
    'kwargs acquire release locked wait notify terminate kill poll communicate returncode stdout stderr stdin mkdir ' +
    'unlink rename glob rglob iterdir is_file is_dir as_posix timestamp isoformat strftime total_seconds date time year ' +
    'month day hour minute second'
  ).split(' '),
);

/** Members of what comes with the language. */
export const BUILTIN = { js, py };
