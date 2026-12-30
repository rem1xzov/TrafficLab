// Fixed-point, decimal-GB surcharge model. Money is rounded once per simulated month.
const GB = 1_000_000_000n;
function fixed(value, places, max, label) {
  const match = /^(0|[1-9]\d{0,6})(?:\.(\d{1,9}))?$/.exec(String(value));
  if (!match || (match[2]?.length ?? 0) > places) throw new RangeError('Invalid ' + label);
  const number = BigInt(match[1]) * 10n ** BigInt(places) + BigInt((match[2] ?? '').padEnd(places, '0') || 0);
  if (number > BigInt(max) * 10n ** BigInt(places)) throw new RangeError(label + ' exceeds ' + max);
  return number;
}
export function makeTariff({capGb, rubPerGb, priorGb, sessions}) {
  if ([capGb, rubPerGb, priorGb, sessions].every(v => v === undefined)) return null;
  if (capGb === undefined || rubPerGb === undefined) throw new Error('Provide both --cap-gb and --rub-per-gb');
  const capBytes = fixed(capGb, 9, 100000, '--cap-gb');
  const priorBytes = fixed(priorGb ?? '0', 9, 100000, '--prior-gb');
  const kopecksPerGb = fixed(rubPerGb, 2, 100000, '--rub-per-gb');
  const count = fixed(sessions ?? '1', 0, 100000, '--sessions');
  if (count < 1n) throw new RangeError('--sessions must be positive');
  return {capBytes: Number(capBytes), priorBytes: Number(priorBytes), kopecksPerGb: Number(kopecksPerGb), sessions: Number(count)};
}
export function projectCost(tariff, mobileBodyBytes) {
  const added = mobileBodyBytes * tariff.sessions;
  const charge = total => (BigInt(Math.max(0, total - tariff.capBytes)) * BigInt(tariff.kopecksPerGb) + GB / 2n) / GB;
  const before = charge(tariff.priorBytes), after = charge(tariff.priorBytes + added);
  return {projectedAddedMobileBytes: added, priorSurchargeRub: Number(before) / 100,
    projectedSurchargeRub: Number(after) / 100, incrementalSurchargeRub: Number(after - before) / 100};
}
