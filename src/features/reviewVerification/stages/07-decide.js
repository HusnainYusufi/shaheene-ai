/**
 * approve        -> no reject or manual_review reasons (notes don't count)
 * manual_review  -> manual_review reasons, no reject reason
 * reject         -> at least one reject reason
 * The AI never pays out on its own: legend-delivery decides what to do with each verdict.
 */
function decide(reasons) {
  if (reasons.some((r) => r.effect === 'reject')) return 'reject';
  if (reasons.some((r) => r.effect === 'manual_review')) return 'manual_review';
  return 'approve';
}

async function run(ctx) {
  ctx.decision = decide(ctx.reasons);
  return { decision: ctx.decision, reasons: ctx.reasons.map((r) => r.code) };
}

export const name = 'decide';
export { run, decide };
