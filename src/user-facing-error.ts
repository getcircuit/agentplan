/**
 * An error for a problem the user can correct, such as an invalid config, a
 * skill preference that cannot be resolved, or an unsupported platform. Its
 * message is safe to print as is; the CLI prints it and exits 1 instead of
 * showing a stack trace.
 */
class UserFacingError extends Error {}

export { UserFacingError }
