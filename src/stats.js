export const round = (value) => Math.round(value * 1000) / 1000;
export function percentile(values, p) {
  if (!values.length) return null;
  if (p < 0 || p > 1 || !Number.isFinite(p)) throw new RangeError('percentile must be between 0 and 1');
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  return round(sorted[lo] + (sorted[hi] - sorted[lo]) * (index - lo));
}
export function expectedSuccessBytes(options, hops) {
  const request = options.requests * options.requestBytes;
  const response = options.requests * options.responseBytes;
  return { request, response, total: hops * (request + response) };
}
