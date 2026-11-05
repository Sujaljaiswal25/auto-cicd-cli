const SHA_PATTERN = /^[0-9a-f]{40}$/;
const NULL_SHA = '0'.repeat(40);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True only for a `push` event to `refs/heads/<deployBranch>` that is not a branch deletion. */
export function isDeployablePush(event: string | undefined, payload: unknown, deployBranch: string): boolean {
  return (
    event === 'push' &&
    isRecord(payload) &&
    payload.ref === `refs/heads/${deployBranch}` &&
    payload.deleted !== true
  );
}

/** Return `payload.after` if it is a valid, non-zero 40-char lowercase hex SHA, else null. */
export function extractCommitSha(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  const after = payload.after;
  if (typeof after !== 'string' || !SHA_PATTERN.test(after) || after === NULL_SHA) return null;
  return after;
}
