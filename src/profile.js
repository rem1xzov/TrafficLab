// One draw per job in numeric order, independent of socket scheduling.
// These random numbers are only for synthetic timings, never server tokens.
export function delayPlan({ requests, delayMs, profile, seed }) {
  let state = seed;
  return Array.from({ length: requests }, () => {
    if (!profile) return delayMs;
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const u = state / 2 ** 32;
    if (profile === 'spikes') return u < 0.2 ? delayMs : 0;
    return Math.floor(u * (delayMs + 1));
  });
}
