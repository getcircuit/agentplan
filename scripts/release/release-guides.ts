import { docsGuides } from '../../src/docs-guides.ts'

/** Rejects release archives missing a guide listed by the CLI. */
export function assertReleaseGuides(entries: string[]): void {
  for (const topic of docsGuides.keys()) {
    const guide = `package/docs/${topic}.md`

    if (!entries.includes(guide)) {
      throw new Error(`tarball does not contain ${guide}`)
    }
  }
}
