import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseGames } from "../src/lib/gameDay";
import { prepareHistory } from "../src/ai/eta/gameDayHistory";
import { outputDirectory, trainGameDayCandidate } from "../src/ai/eta/gameDayTraining";

const [historyFile, scheduleFile, runName] = process.argv.slice(2);
if (!historyFile || !scheduleFile || !runName) throw new Error("Usage: npm run train:game-day -- history.json games.json unique-run-name");
const out = outputDirectory(runName);
const games = parseGames(JSON.parse(readFileSync(scheduleFile, "utf8")));
const history = prepareHistory(JSON.parse(readFileSync(historyFile, "utf8")), games);
const result = trainGameDayCandidate(history, games);
mkdirSync(path.dirname(out), { recursive: true });
mkdirSync(out); // EEXIST refuses to overwrite any previous candidate
writeFileSync(path.join(out, "candidate.json"), JSON.stringify(result.bundle, null, 2), { flag: "wx" });
writeFileSync(path.join(out, "evaluation.json"), JSON.stringify(result.report, null, 2), { flag: "wx" });
console.log(`Saved ${history.provenance} candidate to ${out}. Shipped weights unchanged.`);
console.log(JSON.stringify(result.report, null, 2));
