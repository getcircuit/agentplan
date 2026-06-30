import { UserFacingError } from '../generate.ts'
import { UserFacingError as SkillUserFacingError } from '../skills/index.ts'
import { formatUserFacingError } from '../format/diagnostics.ts'

/**
 * The process exit codes the CLI uses. A value object (const object plus union
 * type) instead of an enum, because the toolchain bans enums under
 * `erasableSyntaxOnly`. `Usage` and `Failure` both map to 1 today; they are kept
 * distinct names so call sites read intent even though the numeric code matches.
 */
export const ExitCode = {
  /** Command completed successfully. */
  Ok: 0,
  /** Bad invocation: unknown command, conflicting flags, missing argument. */
  Usage: 1,
  /** The command ran but reported a problem (verification failure, drift, etc.). */
  Failure: 1,
} as const

/** One of the {@link ExitCode} numeric values. */
export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode]

/**
 * Translates a thrown UserFacingError into an exit code and the one-line stderr
 * message to print. Both the instruction and skill generators throw their own
 * `UserFacingError` class; either is rendered through the shared
 * {@link formatUserFacingError} block. Returns null for any other error so the
 * caller can rethrow or handle it generically.
 */
export function translateUserFacingError(
  error: unknown,
): { code: ExitCodeValue; message: string } | null {
  if (
    error instanceof UserFacingError ||
    error instanceof SkillUserFacingError
  ) {
    return {
      code: ExitCode.Failure,
      message: formatUserFacingError(error.message),
    }
  }

  return null
}
