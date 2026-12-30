export const DEFAULTS = Object.freeze({
  requests: 20, concurrency: 4, requestBytes: 4096, responseBytes: 16384,
  timeoutMs: 2000, delayMs: 0, failEvery: 0,
});
// Bounds keep a lab run finite, independent of the command-line caller.
export const LIMITS = Object.freeze({
  requests: [1, 200], concurrency: [1, 16], requestBytes: [1, 262144],
  responseBytes: [1, 262144], timeoutMs: [50, 10000], delayMs: [0, 10000],
  failEvery: [0, 200],
});
export const MAX_BODY_BUDGET = 64 * 1024 * 1024;
export const MAX_WALL_BUDGET_MS = 120000;

export function validateConfig(input = {}, comparisons = 1) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Expected an options object');
  if (!Number.isSafeInteger(comparisons) || comparisons < 1 || comparisons > 20) throw new RangeError("Invalid comparison count");
  const options = { ...DEFAULTS };
  for (const [key, value] of Object.entries(input)) {
    if (key !== 'seed' && key !== 'profile' && !Object.hasOwn(LIMITS, key)) throw new RangeError(`Unknown option: ${key}`);
    options[key] = value;
  }
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    const value = options[key];
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`${key} must be an integer in [${min}, ${max}]`);
  }
  if (Object.hasOwn(options, 'profile')) {
    if (!['jitter', 'spikes'].includes(options.profile)) throw new RangeError('Expected --profile jitter or spikes');
    if (!options.delayMs) throw new RangeError('A profile requires positive --delay-ms');
    if (!Object.hasOwn(options, 'seed')) options.seed = 1;
    if (!Number.isSafeInteger(options.seed) || options.seed < 0 || options.seed > 0xffffffff) {
      throw new RangeError('--seed must be an integer in [0, 4294967295]');
    }
  } else if (Object.hasOwn(options, 'seed')) {
    throw new RangeError('--seed requires --profile');
  }
  if (options.concurrency > options.requests) throw new RangeError('concurrency cannot exceed requests');
  // One comparison contains one direct and two staged local exchanges per job.
  if (comparisons * 3 * options.requests * (options.requestBytes + options.responseBytes) > MAX_BODY_BUDGET) throw new RangeError('Total comparison body budget exceeds 64 MiB');
  if (comparisons * 2 * Math.ceil(options.requests / options.concurrency) * options.timeoutMs > MAX_WALL_BUDGET_MS) throw new RangeError('Worst-case comparison deadline exceeds 120 seconds');
  return Object.freeze(options);
}
