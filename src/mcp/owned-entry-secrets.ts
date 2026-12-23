// The secrets gate for owned-entry MCP surfaces. Managed
// server entries land inside files users commit, so a hardcoded credential in
// one would leak into git history. This scanner flags a secret-looking literal
// sitting inside a MANAGED entry of a git-tracked user-owned config file. It only
// ever inspects managed entries agentplan wrote; user-authored siblings are never
// scanned.
//
// Env indirection is PER SURFACE: the caller passes the target harness's own
// documented reference PATTERN (from the owned-entry surface registry —
// opencode `{env:VAR}`, Gemini `$VAR`/`${VAR}`, Claude Code `${VAR}`, Cursor
// `${env:VAR}`, Junie `$VAR`/`${env:VAR}`, VS Code `${input:id}`/`${env:VAR}`).
// Only that harness's syntax counts as a reference; another harness's syntax is
// an ordinary literal to this one (an opencode header of "$TOKEN" ships the
// literal string "$TOKEN"), so accepting either form everywhere would wave real
// literals through.
//
// A reference never exempts the REST of the value: a mixed value like
// "Bearer sk-verysecret123 ${TOKEN}" strips its references and the residual
// literal text is judged on its own — otherwise a literal credential could ride
// any reference through the gate. Only benign glue may remain around references:
// auth-scheme words (Bearer/Basic/Token/OAuth) and bare punctuation. Anything
// else in the residual flags exactly as a plain literal would.

/**
 * A single secret finding inside a managed entry: the dotted path to the leaf
 * value (e.g. `headers.AUTHORIZATION`) and why it tripped. `key-name` means the
 * leaf's own key matches a credential-name pattern (token/key/secret/password/
 * ...); `high-entropy` means the value string is long and high-entropy enough to
 * look like a raw credential regardless of its key.
 */
type SecretFinding = {
  valuePath: string
  reason: 'key-name' | 'high-entropy'
}

/**
 * Key names that name a credential, matched against a NORMALIZED key: lowercased
 * with `-` and `_` stripped, so `apiKey`, `api_key`, `api-key`, `X-Api-Key`,
 * `access_token`, and `db_password` all reduce to a matching substring. A leaf
 * whose normalized key matches is a secret slot, so a literal string value there
 * is flagged even if it is short. `auth` covers `authorization`.
 */
const SECRET_KEY_PATTERNS = [
  'token',
  'secret',
  'password',
  'passwd',
  'apikey',
  'auth',
  'credential',
  'privatekey',
]

/**
 * Heuristic for a raw-credential-looking string INDEPENDENT of its key: at least
 * 20 characters, opaque-token SHAPED, and high enough character diversity. Real
 * API keys and tokens are long opaque blobs (`sk-9f3a...`, base64, hex); the
 * shape gate below rules out the two common long non-secret MCP values a bare
 * entropy check would false-positive on — filesystem paths (`/Users/.../dist/
 * index.js`) and command lines (they carry `/`, `\`, or whitespace) — so those
 * never trip the credential-independent rule. A value under a credential-NAMED
 * key is flagged separately regardless of shape, so a secret is never missed for
 * looking path-like; this only bounds the shot-in-the-dark entropy fallback.
 */
const MIN_SECRET_LENGTH = 20
const MIN_SECRET_ENTROPY_BITS = 3.2

/**
 * An opaque-token shape: only the characters real keys use (letters, digits, and
 * the token punctuation `-`, `_`, `.`, `+`, `/`, `=`) — but NOT a path or command.
 * A path or command carries a separator run or whitespace; a token does not. The
 * gate requires BOTH a letter and a digit so a lowercase word or a dashed slug
 * (`server-filesystem`) is not mistaken for a key, while an alphanumeric blob is.
 */
const TOKEN_CHARS = /^[A-Za-z0-9\-_.+/=]+$/
const HAS_WHITESPACE = /\s/
const PATH_SEPARATOR_RUN = /\/\/|\/[A-Za-z]|\\/

function shannonEntropyBits(value: string): number {
  const counts = new Map<string, number>()
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1)

  let bits = 0
  for (const count of counts.values()) {
    const probability = count / value.length
    bits -= probability * Math.log2(probability)
  }
  return bits
}

/**
 * True when `key` names a credential slot. Normalized first — lowercased with
 * `-`/`_` stripped — so hyphenated header spellings (`X-Api-Key`) and snake_case
 * config keys match the same patterns as their camelCase forms.
 */
function keyLooksLikeSecret(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-_]/g, '')
  return SECRET_KEY_PATTERNS.some((pattern) => normalized.includes(pattern))
}

/**
 * True when a string value looks like a raw embedded credential: an opaque token
 * (not a path, URL, or command), long enough, mixing letters and digits, and
 * high-entropy. Env-indirected values are excluded by the caller before this
 * runs, so this only judges literals.
 */
function valueLooksLikeSecret(value: string): boolean {
  if (value.length < MIN_SECRET_LENGTH) return false
  // Reject anything shaped like a path or command line: separators or whitespace.
  if (HAS_WHITESPACE.test(value)) return false
  if (PATH_SEPARATOR_RUN.test(value)) return false
  if (!TOKEN_CHARS.test(value)) return false
  // Require a letter+digit mix so a long lowercase word/slug is not a "token".
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) return false
  return shannonEntropyBits(value) >= MIN_SECRET_ENTROPY_BITS
}

/**
 * Auth-scheme words that legitimately sit as literal glue next to a reference
 * (`"Bearer ${TOKEN}"` is THE documented header shape everywhere). Only these
 * words, and bare punctuation, may remain once references are stripped; any
 * other residual literal is judged as if it stood alone.
 */
const BENIGN_SCHEME_WORDS = new Set(['bearer', 'basic', 'token', 'oauth'])

/**
 * True when a residual token (after reference-stripping) is benign glue: pure
 * punctuation/separators, or a known auth-scheme word (checked with surrounding
 * punctuation trimmed, so "Bearer," still reads as the scheme word).
 */
function isBenignGlueToken(token: string): boolean {
  const core = token.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')
  if (core === '') return true
  return BENIGN_SCHEME_WORDS.has(core.toLowerCase())
}

/**
 * Scans one managed entry value (an opaque parsed shape) for secret-looking
 * string literals, returning one finding per offending leaf. Walks objects and
 * arrays to any depth so a nested `headers`/`env`/`oauth` credential is found.
 *
 * `envReference` is the TARGET HARNESS's own env-reference pattern (from the
 * owned-entry surface registry). Without a pattern, every string is literal.
 * A string leaf containing NO reference is
 * judged whole: flagged when its own key names a credential slot, or the string
 * itself looks like a raw credential. A leaf containing a reference has every
 * reference STRIPPED first and only the residual literal text is judged — a
 * pure reference (plus benign scheme glue like "Bearer ") passes even under a
 * secret-named key, which is the fix the gate steers users toward, but a
 * literal mixed IN with a reference ("Bearer sk-secret123 ${TOKEN}") still
 * flags: the literal ships verbatim no matter how many references sit beside
 * it. Another harness's syntax is never stripped: this harness ships it as a
 * literal.
 */
function scanManagedEntryForSecrets(
  entryValue: unknown,
  envReference: RegExp | undefined,
): SecretFinding[] {
  const findings: SecretFinding[] = []

  // A fresh global instance for stripping: `g` is required to remove EVERY
  // reference, and building it here keeps a caller's non-global regex free of
  // lastIndex state.
  const globalReference =
    envReference &&
    new RegExp(envReference.source, envReference.flags.replace('g', '') + 'g')

  const walk = (value: unknown, valuePath: string, key: string): void => {
    if (typeof value === 'string') {
      // `String.prototype.match` with a global regex is stateless (no
      // lastIndex dependence), unlike `RegExp.prototype.test`.
      if (globalReference && value.match(globalReference) !== null) {
        // The value carries at least one reference. Strip them all and judge
        // only the residual literal text: references are replaced with spaces
        // (so adjacent literals never merge into one token) and benign glue
        // (scheme words, punctuation) is dropped.
        const residualTokens = value
          .replace(globalReference, ' ')
          .split(/\s+/)
          .filter((token) => token !== '' && !isBenignGlueToken(token))

        // Pure reference(s) + benign glue: the documented safe shape, never
        // flagged, even under a secret-named key.
        if (residualTokens.length === 0) return

        // A literal smuggled next to a reference is judged like any literal:
        // any non-benign residual under a credential-named key flags, and a
        // credential-shaped residual token flags regardless of key.
        if (keyLooksLikeSecret(key)) {
          findings.push({ valuePath, reason: 'key-name' })
        } else if (residualTokens.some(valueLooksLikeSecret)) {
          findings.push({ valuePath, reason: 'high-entropy' })
        }
        return
      }

      if (keyLooksLikeSecret(key)) {
        findings.push({ valuePath, reason: 'key-name' })
      } else if (valueLooksLikeSecret(value)) {
        findings.push({ valuePath, reason: 'high-entropy' })
      }
      return
    }

    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        walk(item, `${valuePath}[${index}]`, key)
      })
      return
    }

    if (value !== null && typeof value === 'object') {
      for (const [childKey, childValue] of Object.entries(value)) {
        walk(
          childValue,
          valuePath === '' ? childKey : `${valuePath}.${childKey}`,
          childKey,
        )
      }
    }
  }

  walk(entryValue, '', '')
  return findings
}

export { scanManagedEntryForSecrets }
export type { SecretFinding }
