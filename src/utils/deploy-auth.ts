/**
 * Whether a webhook secret counts as "set". This is the single truthiness check used both to decide
 * whether `serve` verifies signatures and whether deploys are allowed. It does not trim: a
 * whitespace-only secret is set (and signatures are verified with it), matching `verifySignature`'s caller.
 */
export function isSecretSet(secret: string | undefined): secret is string {
  return Boolean(secret);
}

/**
 * - `verified`: a secret is saved, so every request's signature is checked.
 * - `unverified-no-deploy`: no secret and no deploy command; requests are only logged.
 * - `unsigned-allowed`: no secret, a deploy command, and `--allow-unsigned`; anyone can trigger deploys.
 * - `secret-required`: no secret, a deploy command, no `--allow-unsigned`; deploys must be refused.
 */
export type DeployAuthDecision = 'verified' | 'unverified-no-deploy' | 'unsigned-allowed' | 'secret-required';

export interface DeployAuthInput {
  deployConfigured: boolean;
  hasSecret: boolean;
  allowUnsigned: boolean;
}

/** Decide whether `serve` may run deploys given the secret and `--allow-unsigned`. Pure. */
export function decideDeployAuth({ deployConfigured, hasSecret, allowUnsigned }: DeployAuthInput): DeployAuthDecision {
  if (hasSecret) return 'verified';
  if (!deployConfigured) return 'unverified-no-deploy';
  return allowUnsigned ? 'unsigned-allowed' : 'secret-required';
}
