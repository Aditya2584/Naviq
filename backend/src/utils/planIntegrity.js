import crypto from 'node:crypto';

/**
 * Produces a deterministic canonical JSON representation of a validated plan.
 * Any change to action parameters, targets, ordering, or risk-relevant fields changes the hash.
 * Note: Plan integrity hashing detects post-validation mutation; it is NOT authentication or authorization.
 */
function canonicalizeValue(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      const prop = value[key];
      // Treat undefined and null optional object properties identically by omitting them
      if (prop !== undefined && prop !== null) {
        sorted[key] = canonicalizeValue(prop);
      }
    }
    return sorted;
  }
  return value;
}

export function extractIntegrityPayload(plan) {
  const actions = Array.isArray(plan?.actions)
    ? plan.actions.map((a) => ({
        actionId: a.actionId,
        stepNumber: a.stepNumber,
        actionType: a.actionType,
        target: a.target ?? null,
        input: a.input ?? null,
        riskLevel: a.riskLevel,
        requiresApproval: Boolean(a.requiresApproval),
      }))
    : [];

  return canonicalizeValue({
    planId: plan?.planId || '',
    goal: plan?.goal || '',
    status: plan?.status || '',
    stoppedAtApprovalBoundary: Boolean(plan?.stoppedAtApprovalBoundary),
    actions,
  });
}

export function computePlanIntegrityHash(plan) {
  const canonical = JSON.stringify(extractIntegrityPayload(plan));
  const hash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  return {
    algorithm: 'sha256',
    hash,
  };
}

export function verifyPlanIntegrity(plan, expectedHash) {
  if (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedHash)) {
    return false;
  }

  const { hash } = computePlanIntegrityHash(plan);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash.toLowerCase(), 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
