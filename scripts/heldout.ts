/**
 * Score the ETA engine on freshly simulated service windows (unseen seeds).
 *   npm run evaluate:heldout -- [runs=48] [baseSeed=777777]
 * Synthetic data only; see ENGINEERING_METRICS.md.
 */
import { evaluateHeldOut } from "../src/ai/etaEngine";

const runs = Number(process.argv[2] ?? 48);
const baseSeed = Number(process.argv[3] ?? 777777);
const r = evaluateHeldOut({ runs, baseSeed });
console.log(JSON.stringify(r, null, 1));
