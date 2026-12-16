// Try the parser from the command line:
//   node scripts/try.ts "call mom tomorrow at 5pm" [--tz Asia/Tehran] [--now 2026-12-16T20:00:00Z]
import { parse } from "../src/parse.ts";
import { describeRule } from "../src/format.ts";

const args = process.argv.slice(2);
const opt = (name: string) => {
	const i = args.indexOf(name);
	if (i < 0) return undefined;
	const v = args[i + 1];
	args.splice(i, 2);
	return v;
};
const zone = opt("--tz") ?? "Asia/Tehran";
const nowArg = opt("--now");
const now = nowArg ? Date.parse(nowArg) : Date.now();
const fmt = (t: number) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(t);
console.log(`now: ${fmt(now)} (${zone})`);
for (const text of args) {
	const p = parse(text, { now, zone });
	const when = !p.when ? "no time" : p.when.kind === "once" ? fmt(p.when.at) : `${fmt(p.when.at)}  [${describeRule(p.when.rule, zone, "en")}]`;
	console.log(`${JSON.stringify(text)}\n   title: ${JSON.stringify(p.title)}\n   when:  ${when}\n   found: ${p.found.join(" | ")}`);
}
