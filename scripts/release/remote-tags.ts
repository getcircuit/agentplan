/**
 * Parser for `git ls-remote --tags <remote>` output, used by the release
 * preflight to fail fast when the target tag already exists on the remote.
 *
 * Each line is `<sha>\trefs/tags/<name>`, with annotated tags also listing a
 * peeled `refs/tags/<name>^{}` line. The orchestration runs the git command;
 * this pure scanner answers whether a given tag is present, so the decision is
 * testable without a remote. Zero runtime dependencies.
 */

/** True when `tag` has a `refs/tags/<tag>` entry in `git ls-remote --tags` output. */
export function remoteTagExists(lsRemoteOutput: string, tag: string): boolean {
  const target = `refs/tags/${tag}`

  return lsRemoteOutput.split(/\r?\n/).some((line) => {
    const ref = line.split(/\t/)[1]?.trim()

    if (ref === undefined) return false

    // Match the tag ref and its peeled annotated-tag form (`...^{}`), so an
    // annotated tag counts the same as a lightweight one.
    return ref === target || ref === `${target}^{}`
  })
}
