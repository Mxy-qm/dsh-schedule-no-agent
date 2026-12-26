#!/usr/bin/env node
/**
 * Command-line control of the standalone no-agent script schedule.
 *
 *   node scripts/job.mjs list
 *   node scripts/job.mjs add --title "…" --script <path> [--interpreter python|bash] [--timeout 600] (--cron "m h dom mon dow" | --daily HH:MM | --every 300)
 *   node scripts/job.mjs run <id>
 *   node scripts/job.mjs remove <id>
 *
 * The same store the Host plugin reads, so no DSH tool row is needed.
 */

import { ScriptScheduler, localStamp, resolveScriptPath } from "../src/scheduler.mjs";

const argv = process.argv.slice(2);
const command = argv[0];
const flag = (name) => {
	const index = argv.indexOf("--" + name);
	return index >= 0 ? argv[index + 1] : void 0;
};
const scheduler = new ScriptScheduler((line) => console.error("[job] " + line));
await scheduler.load();

if (command === "list" || command === void 0) {
	if (scheduler.jobs.length === 0) console.log("no jobs");
	for (const job of scheduler.jobs) {
		const runs = scheduler.runs[job.id] ?? [];
		const last = runs.find((run) => run.skipped !== true);
		const skip = runs[0] !== void 0 && runs[0].skipped === true ? runs[0] : void 0;
		console.log(job.id + "  " + job.title);
		console.log("   " + job.scriptPath + " (" + job.interpreter + ", " + Math.round(job.timeoutMs / 1000) + "s)");
		console.log("   schedule: " + JSON.stringify(job.schedule) + " | next: " + (typeof job.nextAt === "number" ? localStamp(job.nextAt) : "none"));
		console.log("   last run: " + (last === void 0 ? "never" : last.at + " exit=" + last.exitCode + (last.timedOut ? " timed out" : "")));
		if (skip !== void 0) console.log("   missed: " + skip.missed + " run(s) skipped while DSH was down, last due " + skip.missedTo);
	}
} else if (command === "add") {
	const cron = flag("cron");
	const daily = flag("daily");
	const every = flag("every");
	const schedule = cron !== void 0 ? { kind: "cron", expression: cron } : daily !== void 0 ? { kind: "daily", time: daily } : every !== void 0 ? { kind: "every", seconds: Number(every) } : void 0;
	if (schedule === void 0) throw new Error("supply --cron, --daily, or --every");
	const scriptInput = flag("script");
	if (scriptInput === void 0) throw new Error("supply --script <path>");
	const scriptPath = resolveScriptPath(scriptInput);
	const job = await scheduler.upsert({
		title: flag("title") ?? "script job",
		scriptPath,
		interpreter: flag("interpreter"),
		timeoutSeconds: flag("timeout") === void 0 ? void 0 : Number(flag("timeout")),
		schedule
	});
	console.log("created " + job.id + " | next: " + localStamp(job.nextAt));
} else if (command === "run") {
	const id = argv[1];
	if (id === void 0 || id === "") {
		console.error("usage: node scripts/job.mjs run <id>");
		process.exitCode = 1;
	} else {
		const result = await scheduler.runNow(id);
		if (result === void 0) {
			console.error("not found: " + id);
			process.exitCode = 1;
		} else if (result.busy === true) {
			console.error("busy: " + id);
			process.exitCode = 1;
		} else {
			console.log(JSON.stringify((scheduler.runs[id] ?? [])[0] ?? null, null, 2));
		}
	}
} else if (command === "remove") {
	console.log((await scheduler.remove(argv[1])) ? "removed" : "not found");
} else {
	console.error("unknown command: " + command);
	process.exitCode = 1;
}
