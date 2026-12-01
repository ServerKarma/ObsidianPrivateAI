// Mirrors the CSS lint in Obsidian's community plugin review, which flags
// `!important` because it overrides themes and user snippets.
import { readFileSync } from "node:fs";

const file = "styles.css";
const lines = readFileSync(file, "utf8").split("\n");
const hits = [];
lines.forEach((line, i) => {
	if (/!\s*important/i.test(line)) hits.push(`${file}:${i + 1}: ${line.trim()}`);
});

if (hits.length > 0) {
	console.error("Avoid !important (Obsidian's plugin review flags it). Use a more specific selector instead:");
	for (const hit of hits) console.error(`  ${hit}`);
	process.exit(1);
}
console.log(`${file}: no !important`);
