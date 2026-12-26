/**
 * Standalone no-agent script scheduler.
 *
 * Owns its own job store and timer; it never touches the built-in Schedule
 * service, its storage domain, its tools, or its panel. A job is a script plus
 * a recurrence, and running it costs no model call.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

/** Base DSH home directory, overridable via DSH_HOME. */
function dshHomeDir() {
	const override = process.env.DSH_HOME;
	return typeof override === "string" && override.trim() !== "" ? resolve(override.trim()) : join(homedir(), ".dsh");
}

/** Directory holding the job store, run history, and per-job output logs. */
export function stateDir() {
	const override = process.env.DSH_SCHEDULE_NO_AGENT_DIR;
	if (typeof override === "string" && override.trim() !== "") return resolve(override.trim());
	return join(dshHomeDir(), "schedule-no-agent");
}

/** Allowed directory for scheduled scripts, overridable via DSH_SCRIPTS_DIR or DSH_HOME. */
export function scriptsDir() {
	const override = process.env.DSH_SCRIPTS_DIR;
	if (typeof override === "string" && override.trim() !== "") return resolve(override.trim());
	return join(dshHomeDir(), "scripts");
}

const JOBS_FILE = () => join(stateDir(), "jobs-v2.json");
const RUNS_FILE = () => join(stateDir(), "runs.json");
const OUTPUT_DIR = () => join(stateDir(), "output");

/** Cap of retained characters per captured stream. */
const OUTPUT_CAP = 4000;
/** Runs retained per job. */
const RUNS_KEPT = 20;

/** Read a JSON document, returning undefined when it is missing or unparsable. */
async function readJson(file) {
	try {
		return JSON.parse(await readFile(file, "utf8"));
	} catch {
		return void 0;
	}
}

/** Replace a JSON document atomically. */
async function writeJson(file, value) {
	await mkdir(stateDir(), { recursive: true });
	const tmp = file + ".tmp";
	await writeFile(tmp, JSON.stringify(value, null, 2), "utf8");
	await rename(tmp, file);
}

/* ── five-field cron ── */

const CRON_FIELDS = [
	{ name: "minute", min: 0, max: 59 },
	{ name: "hour", min: 0, max: 23 },
	{ name: "day", min: 1, max: 31 },
	{ name: "month", min: 1, max: 12 },
	{ name: "weekday", min: 0, max: 6 }
];

/** Expand one cron field into the set of values it admits. */
function expandField(text, field) {
	const values = new Set();
	for (const part of text.split(",")) {
		const [range, stepText] = part.split("/");
		const step = stepText === void 0 ? 1 : Number(stepText);
		if (!Number.isInteger(step) || step < 1) throw new Error("cron: invalid step in " + JSON.stringify(part));
		let from;
		let to;
		if (range === "*") {
			from = field.min;
			to = field.max;
		} else if (range.includes("-")) {
			const [a, b] = range.split("-").map(Number);
			from = a;
			to = b;
		} else {
			const single = Number(range);
			from = single;
			to = stepText === void 0 ? single : field.max;
		}
		if (!Number.isInteger(from) || !Number.isInteger(to) || from < field.min || to > field.max || from > to) {
			throw new Error("cron: " + field.name + " value out of range in " + JSON.stringify(part));
		}
		for (let value = from; value <= to; value += step) values.add(value);
	}
	return values;
}

/**
 * Parse a standard five-field cron expression.
 * @param expression - minute hour day month weekday, with * , - and / forms.
 * @returns the field sets, with weekday 7 folded into 0.
 */
export function parseCron(expression) {
	const parts = String(expression).trim().split(/\s+/u);
	if (parts.length !== 5) throw new Error("cron: expected five fields, got " + parts.length);
	if (parts[4] === "7") parts[4] = "0";
	const sets = parts.map((part, index) => expandField(part, CRON_FIELDS[index]));
	return { minute: sets[0], hour: sets[1], day: sets[2], month: sets[3], weekday: sets[4] };
}

/** Whether a local calendar time satisfies the parsed cron. */
function cronMatches(cron, date) {
	if (!cron.minute.has(date.getMinutes()) || !cron.hour.has(date.getHours()) || !cron.month.has(date.getMonth() + 1)) return false;
	const dayRestricted = cron.day.size !== 31;
	const weekdayRestricted = cron.weekday.size !== 7;
	const dayOk = cron.day.has(date.getDate());
	const weekdayOk = cron.weekday.has(date.getDay());
	if (dayRestricted && weekdayRestricted) return dayOk && weekdayOk;
	if (dayRestricted) return dayOk;
	if (weekdayRestricted) return weekdayOk;
	return true;
}

/**
 * Next instant strictly after `from` that satisfies the schedule.
 * @param spec - { kind: "cron" | "daily" | "every", ... } job schedule.
 * @param from - epoch milliseconds to search from.
 * @returns epoch milliseconds of the next run, or undefined beyond one year.
 */
export function nextOccurrence(spec, from) {
	const start = Math.floor(from / 60000) * 60000 + 60000;
	if (spec.kind === "every") {
		const seconds = Number(spec.seconds);
		if (!Number.isInteger(seconds) || seconds < 60) throw new Error("every: seconds must be an integer >= 60");
		return from + seconds * 1000;
	}
	const limit = from + 366 * 24 * 3600 * 1000;
	if (spec.kind === "cron") {
		const cron = parseCron(spec.expression);
		for (let at = start; at <= limit; at += 60000) if (cronMatches(cron, new Date(at))) return at;
		return void 0;
	}
	if (spec.kind === "daily") {
		const [hour, minute] = String(spec.time).split(":").map(Number);
		if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour > 23 || minute > 59) throw new Error("daily: time must be HH:mm");
		const date = new Date(start);
		for (let day = 0; day < 366; day++) {
			const candidate = new Date(date.getFullYear(), date.getMonth(), date.getDate() + day, hour, minute, 0, 0);
			if (candidate.getTime() >= start) return candidate.getTime();
		}
		return void 0;
	}
	throw new Error("schedule kind must be cron, daily, or every");
}

/** Format one instant in local time, for human-facing output. */
export function localStamp(epoch) {
	const date = new Date(epoch);
	const pad = (value) => String(value).padStart(2, "0");
	return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

/**
 * Find the scheduled instants that passed while nothing was watching them.
 *
 * The walk starts at the run that was armed last time and stops at the instant
 * the host is arming now (which can itself be in the past, when DSH starts
 * inside the scheduled minute and is about to fire that run late) or at now.
 * Each step resumes where the previous one ended, so the total cost is bounded
 * by the minutes the host was away, not by the number of runs.
 *
 * @param spec - the job schedule.
 * @param from - epoch ms of the run that was armed but never fired.
 * @param stopAt - epoch ms of the occurrence being armed now, or undefined.
 * @param now - epoch ms of the moment the host came up.
 * @returns undefined when nothing was skipped, else { count, first, last }.
 */
export function missedOccurrences(spec, from, stopAt, now) {
	if (!Number.isFinite(from) || from >= now) return void 0;
	/* "every" is anchored on its own store, so from is an occurrence by definition;
	   cron and daily are calendar based, so snap forward to the first matching minute. */
	let at = spec.kind === "every" ? from : nextOccurrence(spec, from - 60000);
	if (at === void 0) return void 0;
	let count = 0;
	let first;
	let last;
	while (at < now && (stopAt === void 0 || at < stopAt)) {
		if (count === 0) first = at;
		last = at;
		count += 1;
		const next = nextOccurrence(spec, at);
		if (next === void 0 || next <= at) break;
		at = next;
	}
	return count === 0 ? void 0 : { count, first, last };
}

/* ── script execution ── */

let cachedPythonBin;
/** Pick the python binary once: honor DSH_PYTHON, keep "python" on Windows, prefer "python3" on POSIX. */
function pythonBinary() {
	const override = process.env.DSH_PYTHON;
	if (typeof override === "string" && override.trim() !== "") return override.trim();
	if (cachedPythonBin !== void 0) return cachedPythonBin;
	if (process.platform === "win32") {
		cachedPythonBin = "python";
		return cachedPythonBin;
	}
	try {
		const probe = spawnSync("python3", ["--version"], { stdio: "ignore" });
		cachedPythonBin = probe.status === 0 ? "python3" : "python";
	} catch {
		cachedPythonBin = "python";
	}
	return cachedPythonBin;
}

/** Kill an interpreter together with any grandchildren it spawned. */
function killTree(child) {
	if (typeof child.pid === "number") {
		if (process.platform === "win32") {
			try {
				spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
			} catch {}
		} else {
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch {}
		}
	}
	try {
		child.kill("SIGKILL");
	} catch {}
}

/**
 * Run one script to completion with a hard timeout.
 * @param job - job carrying scriptPath, interpreter, and timeoutMs.
 * @returns exit code, timeout flag, and capped stdout/stderr.
 */
export function runScript(job) {
	const isPython = job.interpreter === "python";
	const interpreter = isPython ? pythonBinary() : "bash";
	const argv = isPython ? ["-u", job.scriptPath] : [job.scriptPath];
	return new Promise((resolve) => {
		let child;
		try {
			child = spawn(interpreter, argv, { windowsHide: true, detached: process.platform !== "win32" });
		} catch (error) {
			resolve({ exitCode: -1, timedOut: false, stdout: "", stderr: "spawn failed: " + String(error && error.message || error) });
			return;
		}
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		let settled = false;
		const finish = (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			clearTimeout(deadline);
			resolve({ exitCode: Number.isInteger(code) ? code : -1, timedOut, stdout: stdout.slice(0, OUTPUT_CAP), stderr: stderr.slice(0, OUTPUT_CAP) });
		};
		const timer = setTimeout(() => {
			timedOut = true;
			killTree(child);
		}, job.timeoutMs);
		const deadline = setTimeout(() => finish(-1), job.timeoutMs + 120000);
		child.stdout && child.stdout.on("data", (chunk) => { if (stdout.length < OUTPUT_CAP * 4) stdout += String(chunk); });
		child.stderr && child.stderr.on("data", (chunk) => { if (stderr.length < OUTPUT_CAP * 4) stderr += String(chunk); });
		child.on("error", (error) => {
			if (stderr === "") stderr = "interpreter failed: " + String(error && error.message || error);
			finish(-1);
		});
		child.on("exit", (code) => finish(code));
		child.on("close", (code) => finish(code));
	});
}

/** Resolve the real path of the deepest existing ancestor, preserving non-existent tail segments. */
function realish(targetPath) {
	const abs = resolve(targetPath);
	const tail = [];
	let current = abs;
	while (!existsSync(current)) {
		const parent = dirname(current);
		if (parent === current) return abs;
		tail.unshift(basename(current));
		current = parent;
	}
	let realBase;
	try {
		realBase = realpathSync(current);
	} catch {
		realBase = current;
	}
	return tail.length === 0 ? realBase : join(realBase, ...tail);
}

/**
 * Resolve a script path and enforce that it stays strictly inside scriptsDir().
 * Rejects sibling-prefix bypasses, relative traversal, cross-drive paths, and symlink escapes.
 * @param input - absolute path inside scriptsDir(), or path relative to scriptsDir().
 * @param options - { mustExist?: boolean } when true, verifies the resolved target is an existing file.
 */
export function resolveScriptPath(input, options = {}) {
	const text = String(input ?? "").trim();
	if (text === "") throw new Error("script_path must not be empty");
	const base = scriptsDir();
	const candidate = isAbsolute(text) ? resolve(text) : resolve(base, text);
	const realBase = realish(base);
	const realCandidate = realish(candidate);
	const norm = (value) => (process.platform === "win32" ? value.toLowerCase() : value);
	const rel = relative(norm(realBase), norm(realCandidate));
	if (rel === "" || rel === ".." || rel.startsWith(".." + (process.platform === "win32" ? "\\" : "/")) || rel.startsWith("../") || isAbsolute(rel)) {
		throw new Error("script_path must live under " + base);
	}
	if (options.mustExist === true) {
		if (!existsSync(realCandidate) || !statSync(realCandidate).isFile()) throw new Error("script not found: " + realCandidate);
	}
	return realCandidate;
}

/**
 * Validate and normalize a recurrence spec supplied by a tool or the panel.
 * @param input - { kind: "cron", expression } | { kind: "daily", time } | { kind: "every", seconds }.
 * @returns the normalized spec; throws when a field is unusable.
 */
export function normalizeSchedule(input) {
	if (input === null || typeof input !== "object") throw new Error("schedule must be an object");
	const kind = String(input.kind ?? "");
	if (kind === "cron") {
		const expression = String(input.expression ?? "").trim();
		parseCron(expression);
		return { kind, expression };
	}
	if (kind === "daily") {
		const time = String(input.time ?? "").trim();
		const [hour, minute] = time.split(":").map(Number);
		if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) throw new Error("daily: time must be HH:mm");
		return { kind, time: String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0") };
	}
	if (kind === "every") {
		const seconds = Number(input.seconds);
		if (!Number.isInteger(seconds) || seconds < 60) throw new Error("every: seconds must be an integer >= 60");
		return { kind, seconds };
	}
	throw new Error("schedule kind must be cron, daily, or every");
}

/* ── the scheduler ── */

/** Host-wide no-agent job scheduler with its own durable store. */
export class ScriptScheduler {
	constructor(log = () => {}) {
		this.log = log;
		this.timer = void 0;
		this.stopping = false;
		this.running = new Set();
		this.runningSince = new Map();
		this.jobs = [];
		this.runs = {};
	}

	/**
	 * Load the durable job and run stores, and record what was skipped meanwhile.
	 *
	 * The stored nextAt is the only evidence of what this host still owed. When it
	 * lies in the past and the recomputed nextAt is still ahead, everything in
	 * between was dropped on the floor; that fact is written into the run history,
	 * so a missed tick can never be mistaken for a tick that never existed.
	 */
	async load() {
		const now = Date.now();
		const jobs = await readJson(JOBS_FILE());
		this.jobs = jobs !== null && typeof jobs === "object" && Array.isArray(jobs.jobs) ? jobs.jobs : [];
		const runs = await readJson(RUNS_FILE());
		this.runs = runs !== null && typeof runs === "object" && runs.runs !== null && typeof runs.runs === "object" ? runs.runs : {};
		for (const job of this.jobs) {
			const stored = typeof job.nextAt === "number" && Number.isFinite(job.nextAt) ? job.nextAt : void 0;
			job.nextAt = nextOccurrence(job.schedule, now - 60000) ?? void 0;
			/* A paused job owes nothing, and a job without a stored nextAt predates this check. */
			if (stored === void 0 || job.enabled === false) continue;
			/* A kill between "run finished" and "nextAt saved" leaves a run newer than the
			   armed instant; that instant fired, so start counting after it. Manual runs
			   move no schedule and are not evidence of a scheduled fire. */
			const owed = this.lastFired(job, stored);
			if (owed === null) continue;
			let missed;
			try {
				missed = missedOccurrences(job.schedule, owed, job.nextAt, now);
			} catch {
				missed = void 0;
			}
			if (missed !== void 0) await this.noteMissed(job, missed, now);
		}
		/* Store the refreshed nextAt, so the same window is never reported twice. */
		try { await this.persistJobs(); } catch (error) { this.log("persist jobs failed: " + String(error && error.message || error)); }
	}

	/**
	 * First instant of a job that is still owed, given what last time armed and ran.
	 * @returns the instant to start counting from, or null when nothing is owed.
	 */
	lastFired(job, stored) {
		const list = Array.isArray(this.runs[job.id]) ? this.runs[job.id] : [];
		const ran = list.find((run) => run.skipped !== true && run.manual !== true);
		if (ran === void 0 || typeof ran.startedAt !== "string") return stored;
		const started = Date.parse(ran.startedAt);
		if (!Number.isFinite(started) || started < stored - 5000) return stored;
		return nextOccurrence(job.schedule, stored) ?? null;
	}

	/** Note that these instants passed unrun because no host was watching them. */
	async noteMissed(job, missed, now) {
		const list = Array.isArray(this.runs[job.id]) ? this.runs[job.id] : [];
		const missedFrom = new Date(missed.first).toISOString();
		const missedTo = new Date(missed.last).toISOString();
		const seen = list[0];
		if (seen !== void 0 && seen.skipped === true && seen.missedTo === missedTo) return;
		const note = {
			at: new Date(now).toISOString(),
			startedAt: null,
			durationMs: null,
			exitCode: null,
			timedOut: false,
			manual: false,
			skipped: true,
			missed: missed.count,
			missedFrom,
			missedTo,
			stdout: "",
			stderr: ""
		};
		this.runs[job.id] = [note, ...list].slice(0, RUNS_KEPT);
		this.log("skipped " + job.id + " x" + missed.count + " (" + missedFrom + " -> " + missedTo + ")");
		try { await this.persistRuns(); } catch (error) { this.log("persist runs failed: " + String(error && error.message || error)); }
		try { await this.appendLog(job, note); } catch (error) { this.log("append log failed: " + String(error && error.message || error)); }
	}

	/** Persist the job list. */
	async persistJobs() {
		await writeJson(JOBS_FILE(), { version: 2, jobs: this.jobs });
	}

	/** Persist the run history. */
	async persistRuns() {
		await writeJson(RUNS_FILE(), { version: 1, runs: this.runs });
	}

	/** Start the dispatch loop. */
	start() {
		this.stopping = false;
		this.schedule();
	}

	/** Stop dispatch and wait for the in-flight run to finish. */
	async stop() {
		this.stopping = true;
		if (this.timer !== void 0) clearTimeout(this.timer);
		this.timer = void 0;
		while (this.running.size > 0) await new Promise((resolve) => setTimeout(resolve, 50));
	}

	/** Arm the timer for the earliest pending job. */
	schedule() {
		if (this.stopping) return;
		if (this.timer !== void 0) clearTimeout(this.timer);
		this.timer = void 0;
		const pending = this.jobs.filter((job) => job.enabled !== false && typeof job.nextAt === "number");
		if (pending.length === 0) return;
		const at = Math.min(...pending.map((job) => job.nextAt));
		const delay = Math.max(0, Math.min(at - Date.now(), 2147483647));
		this.timer = setTimeout(() => {
			this.timer = void 0;
			this.dispatch().catch((error) => this.log("dispatch failed: " + String(error && error.stack || error)));
		}, delay);
		this.timer.unref && this.timer.unref();
	}

	/** Run every due job and re-arm the timer. */
	async dispatch() {
		if (this.stopping) return;
		const now = Date.now();
		for (const job of this.jobs) {
			if (this.stopping) return;
			if (job.enabled === false || typeof job.nextAt !== "number" || job.nextAt > now) continue;
			await this.execute(job, false);
			job.nextAt = nextOccurrence(job.schedule, Math.max(now, job.nextAt)) ?? void 0;
			await this.persistJobs();
		}
		this.schedule();
	}

	/** Add or replace one job. */
	async upsert(input) {
		const source = input.rootPath ?? input.scriptPath;
		const job = {
			id: input.id ?? "job-" + Math.random().toString(36).slice(2) + Date.now().toString(36),
			title: String(input.title ?? "script job"),
			scriptPath: String(source),
			interpreter: input.interpreter === "python" ? "python" : "bash",
			timeoutMs: Number.isInteger(input.timeoutSeconds) ? input.timeoutSeconds * 1000 : 60000,
			schedule: normalizeSchedule(input.schedule),
			enabled: input.enabled !== false,
			...(typeof input.sessionId === "string" && input.sessionId !== "" ? { sessionId: input.sessionId } : {}),
			createdAt: new Date().toISOString()
		};
		job.nextAt = nextOccurrence(job.schedule, Date.now()) ?? void 0;
		if (job.nextAt === void 0) throw new Error("schedule has no future occurrence within a year");
		const index = this.jobs.findIndex((candidate) => candidate.id === job.id);
		if (index >= 0) this.jobs[index] = job;
		else this.jobs.push(job);
		await this.persistJobs();
		this.schedule();
		return job;
	}

	/** Edit one job in place; only the supplied fields change. */
	async update(id, patch) {
		const index = this.jobs.findIndex((candidate) => candidate.id === id);
		if (index < 0) return void 0;
		const next = { ...this.jobs[index] };
		if (typeof patch.title === "string" && patch.title.trim() !== "") next.title = patch.title.trim();
		if (typeof patch.scriptPath === "string" && patch.scriptPath.trim() !== "") {
			next.scriptPath = resolveScriptPath(patch.scriptPath, { mustExist: true });
		}
		if (patch.interpreter === "python" || patch.interpreter === "bash") next.interpreter = patch.interpreter;
		if (patch.timeoutSeconds !== void 0) {
			const seconds = Number(patch.timeoutSeconds);
			if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) throw new Error("timeout_seconds must be an integer 1..3600");
			next.timeoutMs = seconds * 1000;
		}
		if (patch.schedule !== void 0) {
			const schedule = normalizeSchedule(patch.schedule);
			const at = nextOccurrence(schedule, Date.now());
			if (at === void 0) throw new Error("schedule has no future occurrence within a year");
			next.schedule = schedule;
			next.nextAt = at;
		}
		if (patch.sessionId !== void 0) {
			const sessionId = String(patch.sessionId).trim();
			if (sessionId === "") delete next.sessionId;
			else next.sessionId = sessionId;
		}
		if (patch.enabled !== void 0) next.enabled = patch.enabled !== false;
		if (next.enabled !== false && typeof next.nextAt !== "number") next.nextAt = nextOccurrence(next.schedule, Date.now()) ?? void 0;
		this.jobs[index] = next;
		await this.persistJobs();
		this.schedule();
		return next;
	}

	/** Remove one job. */
	async remove(id) {
		const before = this.jobs.length;
		this.jobs = this.jobs.filter((job) => job.id !== id);
		if (this.jobs.length === before) return false;
		await this.persistJobs();
		this.schedule();
		return true;
	}

	/** Enable or pause one job without touching its schedule. */
	async setEnabled(id, enabled) {
		const job = this.jobs.find((candidate) => candidate.id === id);
		if (job === void 0) return void 0;
		job.enabled = enabled !== false;
		if (job.enabled && typeof job.nextAt !== "number") job.nextAt = nextOccurrence(job.schedule, Date.now()) ?? void 0;
		await this.persistJobs();
		this.schedule();
		return job;
	}

	/** Start one job in the background and return immediately, for the panel's Run button. */
	launch(id) {
		const job = this.jobs.find((candidate) => candidate.id === id);
		if (job === void 0) return void 0;
		if (this.running.has(job.id)) return { busy: true, job };
		void this.execute(job, true).catch((error) => this.log("manual run failed: " + String(error && error.stack || error)));
		return { busy: false, job };
	}

	/** Detached view of every job and its recent runs, for the panel. */
	snapshot() {
		const jobs = this.jobs.map((job) => {
			const runs = Array.isArray(this.runs[job.id]) ? this.runs[job.id] : [];
			return {
				id: job.id,
				title: job.title,
				scriptPath: job.scriptPath,
				interpreter: job.interpreter,
				timeoutSeconds: Math.round((job.timeoutMs ?? 60000) / 1000),
				schedule: job.schedule,
				sessionId: typeof job.sessionId === "string" ? job.sessionId : null,
				enabled: job.enabled !== false,
				nextAt: typeof job.nextAt === "number" ? job.nextAt : null,
				nextAtLocal: typeof job.nextAt === "number" ? localStamp(job.nextAt) : null,
				runCount: runs.length,
				runs: runs.slice(0, 20).map((run) => ({
					at: run.at,
					startedAt: run.startedAt ?? null,
					durationMs: typeof run.durationMs === "number" ? run.durationMs : null,
					exitCode: typeof run.exitCode === "number" ? run.exitCode : null,
					timedOut: run.timedOut === true,
					manual: run.manual === true,
					skipped: run.skipped === true,
					missed: typeof run.missed === "number" ? run.missed : null,
					missedFrom: typeof run.missedFrom === "string" ? run.missedFrom : null,
					missedTo: typeof run.missedTo === "string" ? run.missedTo : null,
					stdout: run.stdout ?? "",
					stderr: run.stderr ?? ""
				}))
			};
		});
		jobs.sort((left, right) => (left.nextAt ?? Number.MAX_SAFE_INTEGER) - (right.nextAt ?? Number.MAX_SAFE_INTEGER));
		return { now: Date.now(), stateDir: stateDir(), running: [...this.running], runningSince: Object.fromEntries(this.runningSince), jobs };
	}

	/** Run one job immediately, without moving its schedule. */
	async runNow(id) {
		const job = this.jobs.find((candidate) => candidate.id === id);
		if (job === void 0) return void 0;
		if (this.running.has(job.id)) return { busy: true, job };
		await this.execute(job, true);
		return { busy: false, job };
	}

	/** Execute one job, record the run, and append its output log. */
	async execute(job, manual) {
		this.running.add(job.id);
		const startedAt = Date.now();
		this.runningSince.set(job.id, startedAt);
		this.log("run " + job.id + (manual ? " (manual)" : ""));
		try {
			const result = await runScript(job);
			const run = {
				at: new Date().toISOString(),
				startedAt: new Date(startedAt).toISOString(),
				durationMs: Date.now() - startedAt,
				exitCode: result.exitCode,
				timedOut: result.timedOut,
				stdout: result.stdout,
				stderr: result.stderr,
				...(manual ? { manual: true } : {})
			};
			const list = Array.isArray(this.runs[job.id]) ? this.runs[job.id] : [];
			this.runs[job.id] = [run, ...list].slice(0, RUNS_KEPT);
			await this.persistRuns();
			await this.appendLog(job, run);
			return run;
		} finally {
			this.running.delete(job.id);
			this.runningSince.delete(job.id);
		}
	}

	/** Append one run to the job's rolling output log. */
	async appendLog(job, run) {
		await mkdir(OUTPUT_DIR(), { recursive: true });
		const file = join(OUTPUT_DIR(), job.id.replace(/[^a-zA-Z0-9._-]/gu, "_") + ".log");
		let previous = "";
		try {
			previous = await readFile(file, "utf8");
		} catch {}
		/* A skip note has no exit code: it says the host was absent, nothing ran. */
		const flag = run.skipped === true
			? "skipped · host down · " + String(run.missed) + " missed (" + run.missedFrom + " -> " + run.missedTo + ")"
			: "exit " + run.exitCode + (run.timedOut ? " · timed out" : "") + (run.manual ? " · manual" : "");
		const body = run.skipped === true
			? "these instants were never run\n"
			: (run.stdout === "" ? "" : run.stdout + "\n") + (run.stderr === "" ? "" : "[stderr]\n" + run.stderr + "\n");
		await writeFile(file, (previous + "===== " + run.at + " · " + flag + " =====\n" + body).slice(-262144), "utf8");
	}
}
