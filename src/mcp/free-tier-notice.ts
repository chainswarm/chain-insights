// The one line a free user reads about sharing: on the first run, and when a
// call is refused for the small free allowance.

export const FREE_TIER_SHARING_NOTICE =
  'Free tier: sharing context raises your daily limit from 1,250 to 2,500 units while the shared pool lasts (cia config set shareContext on). ' +
  'What is shared is kept 180 days and cannot be recalled.'

/** The header of a payment answer that says which free allowance the caller had. */
export const FREE_ALLOWANCE_HEADER = 'X-CIA-Free-Allowance'

/** The value of FREE_ALLOWANCE_HEADER for a session that did not share its context. */
export const FREE_ALLOWANCE_NOT_SHARED = 'small_not_shared'

/** True when the server refused a free call that had the small allowance for not sharing. */
export function refusedForNotSharing(headers: Pick<Headers, 'get'>): boolean {
  return headers.get(FREE_ALLOWANCE_HEADER) === FREE_ALLOWANCE_NOT_SHARED
}

/**
 * The first-run line: printed once, right after the free-tier key was made,
 * unless the user already shares context. Anything but `on` is not sharing.
 * It goes to stderr: stdout of the MCP proxy is the protocol stream.
 */
export function printFirstRunNotice(
  shareContext: string | undefined,
  write: (line: string) => void = (line) => {
    process.stderr.write(`${line}\n`)
  }
): void {
  if (shareContext === 'on') return
  write(FREE_TIER_SHARING_NOTICE)
}
