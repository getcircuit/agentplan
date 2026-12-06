/**
 * 1.x namespaces whose skills have no key derivable from the key alone: their
 * folder is not the first path segment, so the user picks the skill's name or
 * its path.
 */
const NAMESPACES_WITHOUT_REPLACEMENT = new Set(['local', 'root', 'workspace'])

// The 2.0 key that selects what a 1.x `<namespace>:<value>` key meant, or
// null when it cannot be derived from the key alone. A line comment, because
// the forms contain the characters that close a block comment:
//   ns:*      -> ns/**
//   *:name    -> name
//   *:a/b     -> */a/b
//   ns:a/b    -> ns/a/b
//   ns:name   -> name
//   source:p  -> p/**
// `local:`, `workspace:` and `root:` keys have no replacement.
function namespaceKeyReplacement(key: string): string | null {
  const colon = key.indexOf(':')

  if (colon <= 0) return null

  const namespace = key.slice(0, colon)
  const rawValue = key.slice(colon + 1)
  const value = (
    rawValue.startsWith('./') ? rawValue.slice(2) : rawValue
  ).replace(/\/+$/, '')

  if (!value || NAMESPACES_WITHOUT_REPLACEMENT.has(namespace)) return null
  if (namespace === 'source') return `${value}/**`
  if (value.includes('/')) return `${namespace}/${value}`
  if (value === '*' && namespace !== '*') return `${namespace}/**`
  return value
}

export { namespaceKeyReplacement }
