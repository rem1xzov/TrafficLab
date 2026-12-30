import { selfTest } from './health.js';

console.log(JSON.stringify(await selfTest()));
