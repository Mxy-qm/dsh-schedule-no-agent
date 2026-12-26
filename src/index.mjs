/**
 * No-agent script schedule — a dependency-free host plugin.
 *
 * Owns its own job store, its own timer, and its own five model-facing tools.
 * It imports no host package at all: the tool specs it hands to ctx.tools are
 * already in the registry's shape (JSON-Schema parameters + output descriptor),
 * so there is no defineTool call and no second copy of any host module — the
 * failure mode that once made sessions unopenable.
 */

import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ScriptScheduler, localStamp, parseCron, resolveScriptPath, scriptsDir } from "./scheduler.mjs";

/** Plugin name registered with the Loader. */
export const name = "script-schedule";
/** The tool registry is the only service this plugin needs (same shape as @local/dsh-pm). */
export const inject = ["tools"];

const TEXT = (value) => [{ type: "text", text: JSON.stringify(value, null, 2) }];

/** Session that invoked a tool call, when the host exposes one. */
function callerSessionId(exec) {
	try {
		const id = exec !== null && exec !== void 0 && exec.agent !== void 0 && exec.agent !== null && exec.agent.session !== void 0
			? exec.agent.session.id
			: void 0;
		return typeof id === "string" && id !== "" ? id : void 0;
	} catch {
		return void 0;
	}
}

/** Validate and normalize the recurrence argument of one create call. */
function readSchedule(args) {
	if (typeof args.cron === "string" && args.cron.trim() !== "") { parseCron(args.cron); return { kind: "cron", expression: args.cron.trim() }; }
	if (typeof args.daily === "string" && args.daily.trim() !== "") return { kind: "daily", time: args.daily.trim() };
	if (args.every_seconds !== void 0) return { kind: "every", seconds: Number(args.every_seconds) };
	throw new Error("supply exactly one of cron, daily, or every_seconds");
}

/** Resolve the script file of one create request, writing an inline script first. */
async function resolveScript(args, id) {
	if (typeof args.script === "string" && args.script.trim() !== "") {
		const interpreter = args.interpreter === "python" ? "python" : "bash";
		const dir = scriptsDir();
		await mkdir(dir, { recursive: true });
		const file = resolveScriptPath(id + (interpreter === "python" ? ".py" : ".sh"));
		await writeFile(file, args.script, "utf8");
		return { scriptPath: file, interpreter };
	}
	if (typeof args.script_path === "string" && args.script_path.trim() !== "") {
		const file = resolveScriptPath(args.script_path);
		return { scriptPath: file, interpreter: args.interpreter === "python" || file.endsWith(".py") ? "python" : "bash" };
	}
	throw new Error("supply script or script_path");
}

/** Registry-ready output descriptor: every tool returns a plain JSON value rendered as text. */
const OUTPUT = { schema: { type: "object", additionalProperties: true }, render: TEXT };

/** Build the five tool specs over one scheduler. */
function toolSpecs(scheduler, ready) {
	return [
		{
			name: "script_job_create",
			description: "Create a no-agent script job: a command plus a recurrence, run with no LLM call. Supply exactly one of cron (\"m h dom mon dow\"), daily (\"HH:MM\"), or every_seconds. Non-empty stdout is recorded; empty stdout is a silent tick.",
			parameters: {
				type: "object",
				properties: {
					title: { type: "string", description: "Job name in the user's language: action plus object." },
					script: { type: "string", description: "Inline script body; written under ~/.dsh/scripts." },
					script_path: { type: "string", description: "Existing script under ~/.dsh/scripts." },
					interpreter: { type: "string", enum: ["bash", "python"], description: "bash (default) or python." },
					timeout_seconds: { type: "number", description: "Execution timeout, 1 to 3600 seconds. Default 60." },
					cron: { type: "string", description: "Standard five-field cron expression." },
					daily: { type: "string", description: "Daily local time, HH:MM." },
					every_seconds: { type: "number", description: "Fixed interval in seconds, at least 60." }
				},
				required: ["title"]
			},
			output: OUTPUT,
			isConcurrencySafe: () => false,
			async execute(args, exec) {
				try {
					await ready;
					const schedule = readSchedule(args);
					const id = "scriptjob-" + Math.random().toString(36).slice(2, 10);
					const script = await resolveScript(args, id);
					const job = await scheduler.upsert({
						id,
						title: String(args.title ?? basename(script.scriptPath)),
						scriptPath: script.scriptPath,
						interpreter: script.interpreter,
						timeoutSeconds: args.timeout_seconds,
						schedule,
						sessionId: callerSessionId(exec)
					});
					return { id: job.id, title: job.title, scriptPath: job.scriptPath, interpreter: job.interpreter, schedule: job.schedule, nextAt: new Date(job.nextAt).toISOString(), nextAtLocal: localStamp(job.nextAt) };
				} catch (error) {
					return { error: String(error && error.message || error) };
				}
			},
			presentCall: (args) => ({ card: "generic", title: "Create script job", kind: "other", rawInput: args.title })
		},
		{
			name: "script_job_list",
			description: "List every no-agent script job with its recurrence, next run, last run summary, and any runs skipped while DSH was not running.",
			parameters: { type: "object", properties: {} },
			output: OUTPUT,
			isConcurrencySafe: () => true,
			async execute() {
				await ready;
				const jobs = [];
				for (const job of scheduler.jobs) {
					const runs = Array.isArray(scheduler.runs[job.id]) ? scheduler.runs[job.id] : [];
					const last = runs.find((run) => run.skipped !== true);
					const skip = runs[0] !== void 0 && runs[0].skipped === true ? runs[0] : null;
					jobs.push({
						id: job.id,
						title: job.title,
						schedule: job.schedule,
						sessionId: typeof job.sessionId === "string" ? job.sessionId : null,
						enabled: job.enabled !== false,
						nextAtLocal: typeof job.nextAt === "number" ? localStamp(job.nextAt) : null,
						scriptPath: job.scriptPath,
						interpreter: job.interpreter,
						timeoutSeconds: Math.round(job.timeoutMs / 1000),
						lastRun: last === void 0 ? null : { at: last.at, durationMs: typeof last.durationMs === "number" ? last.durationMs : null, exitCode: last.exitCode, timedOut: last.timedOut, stdout: last.stdout, stderr: last.stderr },
						missed: skip === null ? null : { at: skip.at, count: skip.missed, from: skip.missedFrom, to: skip.missedTo }
					});
				}
				return { jobs };
			},
			presentCall: () => ({ card: "generic", title: "List script jobs", kind: "read" })
		},
		{
			name: "script_job_run",
			description: "Run one no-agent script job immediately, leaving its schedule untouched.",
			parameters: { type: "object", properties: { id: { type: "string", description: "Job id." } }, required: ["id"] },
			output: OUTPUT,
			isConcurrencySafe: () => false,
			async execute(args) {
				await ready;
				const result = await scheduler.runNow(String(args.id));
				if (result === void 0) return { id: String(args.id), error: "not found" };
				if (result.busy === true) return { id: String(args.id), busy: true };
				return { id: result.job.id, run: (scheduler.runs[result.job.id] ?? [])[0] ?? null };
			},
			presentCall: (args) => ({ card: "generic", title: "Run script job", kind: "other", rawInput: args.id })
		},
		{
			name: "script_job_update",
			description: "Edit one no-agent script job: title, script path, interpreter, timeout, recurrence, or the enabled flag. Only the fields you supply change.",
			parameters: {
				type: "object",
				properties: {
					id: { type: "string", description: "Job id." },
					title: { type: "string", description: "New job name." },
					script_path: { type: "string", description: "Existing script path under ~/.dsh/scripts (relative, or absolute within that directory)." },
					interpreter: { type: "string", enum: ["bash", "python"], description: "bash or python." },
					timeout_seconds: { type: "number", description: "Execution timeout, 1 to 3600 seconds." },
					cron: { type: "string", description: "New five-field cron expression." },
					daily: { type: "string", description: "New daily local time, HH:MM." },
					every_seconds: { type: "number", description: "New fixed interval in seconds, at least 60." },
					enabled: { type: "boolean", description: "false pauses the job, true resumes it." },
					session_id: { type: "string", description: "Session this job belongs to; an empty string clears it." }
				},
				required: ["id"]
			},
			output: OUTPUT,
			isConcurrencySafe: () => false,
			async execute(args) {
				try {
					await ready;
					const patch = {};
					if (args.title !== void 0) patch.title = args.title;
					if (args.script_path !== void 0) patch.scriptPath = args.script_path;
					if (args.interpreter !== void 0) patch.interpreter = args.interpreter;
					if (args.timeout_seconds !== void 0) patch.timeoutSeconds = args.timeout_seconds;
					if (args.enabled !== void 0) patch.enabled = args.enabled;
					if (args.session_id !== void 0) patch.sessionId = args.session_id;
					if (args.cron !== void 0 || args.daily !== void 0 || args.every_seconds !== void 0) patch.schedule = readSchedule(args);
					const job = await scheduler.update(String(args.id), patch);
					if (job === void 0) return { id: String(args.id), error: "not found" };
					return { id: job.id, title: job.title, scriptPath: job.scriptPath, interpreter: job.interpreter, schedule: job.schedule, enabled: job.enabled !== false, nextAtLocal: typeof job.nextAt === "number" ? localStamp(job.nextAt) : null };
				} catch (error) {
					return { error: String(error && error.message || error) };
				}
			},
			presentCall: (args) => ({ card: "generic", title: "Update script job", kind: "other", rawInput: args.id })
		},
		{
			name: "script_job_delete",
			description: "Delete one no-agent script job. Its run history is kept.",
			parameters: { type: "object", properties: { id: { type: "string", description: "Job id." } }, required: ["id"] },
			output: OUTPUT,
			isConcurrencySafe: () => false,
			async execute(args) {
				await ready;
				return { id: String(args.id), deleted: await scheduler.remove(String(args.id)) };
			},
			presentCall: (args) => ({ card: "generic", title: "Delete script job", kind: "other", rawInput: args.id })
		}
	];
}

/** Package version of the running host half, read once and shown in the panel. */
let hostVersionCache;
function hostVersion() {
	if (hostVersionCache !== void 0) return hostVersionCache;
	try {
		const file = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
		const parsed = JSON.parse(readFileSync(file, "utf8"));
		hostVersionCache = typeof parsed.version === "string" ? parsed.version : "unknown";
	} catch {
		hostVersionCache = "unknown";
	}
	return hostVersionCache;
}

/** JSON response helper shared by the panel routes. */
function jsonResponse(value, status = 200) {
	return new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
	});
}

/** Read a JSON body, tolerating an empty or malformed one. */
async function readJsonBody(request) {
	try {
		const parsed = await request.json();
		return parsed !== null && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

/**
 * Serve the panel API inside the host connection fence.
 *
 * These are exact Fetch routes under /api, so the browser reads them with a
 * plain same-origin fetch and only an admitted owner peer may call them. In a
 * composition without a connection service nothing is registered and the
 * five tools stay the only entry point.
 */
function registerPanelRoutes(ctx, scheduler, ready) {
	ctx.inject(["connection"], (scope) => {
		const guard = (handle) => async (request) => {
			try {
				await ready;
				return await handle(request);
			} catch (error) {
				return jsonResponse({ error: String(error && error.message || error) }, 500);
			}
		};
		const routes = [
			{
				path: "/api/script-jobs",
				methods: ["GET"],
				fetch: () => jsonResponse({ ...scheduler.snapshot(), hostVersion: hostVersion() })
			},
			{
				path: "/api/script-jobs/panel.css",
				methods: ["GET"],
				fetch: async () => {
					/* Served from the source file, so a style tweak only needs a page refresh. */
					const file = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "panel.css");
					const text = await readFile(file, "utf8");
					return new Response(text, { headers: { "content-type": "text/css; charset=utf-8", "cache-control": "no-store" } });
				}
			},
			{
				path: "/api/script-jobs/run",
				methods: ["POST"],
				fetch: async (request) => {
					const body = await readJsonBody(request);
					const outcome = scheduler.launch(String(body.id ?? ""));
					if (outcome === void 0) return jsonResponse({ error: "not found" }, 404);
					return jsonResponse({ id: String(body.id ?? ""), busy: outcome.busy === true, snapshot: scheduler.snapshot() });
				}
			},
			{
				path: "/api/script-jobs/toggle",
				methods: ["POST"],
				fetch: async (request) => {
					const body = await readJsonBody(request);
					const job = await scheduler.setEnabled(String(body.id ?? ""), body.enabled !== false);
					if (job === void 0) return jsonResponse({ error: "not found" }, 404);
					return jsonResponse({ id: job.id, enabled: job.enabled !== false, snapshot: scheduler.snapshot() });
				}
			},
			{
				path: "/api/script-jobs/update",
				methods: ["POST"],
				fetch: async (request) => {
					const body = await readJsonBody(request);
					const patch = {};
					for (const key of ["title", "scriptPath", "interpreter", "timeoutSeconds", "schedule", "enabled", "sessionId"]) {
						if (body[key] !== void 0) patch[key] = body[key];
					}
					try {
						const job = await scheduler.update(String(body.id ?? ""), patch);
						if (job === void 0) return jsonResponse({ error: "not found" }, 404);
						return jsonResponse({ id: job.id, snapshot: scheduler.snapshot() });
					} catch (error) {
						return jsonResponse({ error: String(error && error.message || error) }, 400);
					}
				}
			},
			{
				path: "/api/script-jobs/delete",
				methods: ["POST"],
				fetch: async (request) => {
					const body = await readJsonBody(request);
					const id = String(body.id ?? "");
					const deleted = await scheduler.remove(id);
					return jsonResponse({ id, deleted, snapshot: scheduler.snapshot() });
				}
			}
		];
		for (const route of routes) {
			const fetchRoute = { path: route.path, methods: route.methods, requestBody: "buffered", fetch: guard(route.fetch) };
			scope.effect(() => scope.connection.fetch.register(fetchRoute), "script-schedule: " + route.path);
		}
	});
}

/** Mount the scheduler and register its tools on the mounting scope. */
export function apply(ctx) {
	const scheduler = new ScriptScheduler((line) => {
		try { ctx.logger.info("[script-schedule] " + line); } catch {}
	});
	const ready = scheduler.load().then(() => scheduler.start());
	ctx.effect(() => (() => { void ready.then(() => scheduler.stop()); }), "script-schedule: scheduler lifetime");
	/* One registration on this scope reaches the agents created under it; the per-agent
	   "agent/created" fan-out became dead code when 0.3.0 moved agent ownership to ctx.agents
	   and started emitting that event with { agent, source, signal } instead of the agent. */
	const registerInto = (scope) => {
		if (typeof scope?.tools?.register !== "function") return;
		for (const spec of toolSpecs(scheduler, ready)) {
			try {
				scope.tools.register(spec);
			} catch (error) {
				try { ctx.logger.warn("[script-schedule] tool " + spec.name + " rejected: " + String(error && error.message || error)); } catch {}
			}
		}
	};
	registerPanelRoutes(ctx, scheduler, ready);
	registerInto(ctx);
}
