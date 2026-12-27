#!/usr/bin/env node
/**
 * Read-only contract & syntax verification for the zero-build dsh-schedule-no-agent bundle.
 *
 * Never writes or modifies any file on disk. Exits 0 on pass, 1 on any violation.
 *
 *   node scripts/check.mjs
 *   npm run check
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const BUNDLE_NAME = "@dsh-local/dsh-schedule-no-agent-bundle";

/** Modules the shell already provides as static modules; the client may require only these. */
const STATIC_MODULES = new Set([
	"react",
	"react/jsx-runtime",
	"react-dom",
	"react-dom/client",
	"@deepseek-ai/cordis",
	"zod",
	"@tanstack/react-virtual",
	"@deepseek-ai/dsh-client-store",
	"@deepseek-ai/dsh-client-ui-slots",
	"@deepseek-ai/dsh-client-ui-primitives",
	"@deepseek-ai/dsh-client-ui-dockkit",
	"@deepseek-ai/dsh-client-ui-slots/client",
	"@deepseek-ai/dsh-client-ui-primitives/client",
	"@deepseek-ai/dsh-client-ui-dockkit/client"
]);

const problems = [];
const check = (cond, msg) => { if (!cond) problems.push(msg); };

const readText = (rel) => {
	const full = join(REPO, rel);
	if (!existsSync(full)) {
		problems.push("missing required file: " + rel);
		return "";
	}
	return readFileSync(full, "utf8");
};

/* 1. Manifest & metadata */
const pkgText = readText("package.json");
let pkg = {};
try {
	pkg = JSON.parse(pkgText);
} catch (error) {
	problems.push("package.json is not valid JSON: " + error.message);
}
check(pkg.name === BUNDLE_NAME, "package.json name must be " + BUNDLE_NAME);
check(pkg.main === "lib/index.js", "package.json main must be lib/index.js");
check(pkg.license === "SEE LICENSE IN LICENSE", "package.json license must be SEE LICENSE IN LICENSE");
check(pkg.exports?.["."] !== void 0, "package.json must export .");
check(pkg.exports?.["./client"] !== void 0, "package.json must export ./client");
check(pkg.exports?.["./locale/*.json"] === "./locale/*.json", "package.json must export ./locale/*.json");
check(pkg.exports?.["./icon"] === "./icon.svg", "package.json must export ./icon");
check(pkg.exports?.["./cordis.patch.yml"] === "./cordis.patch.yml", "package.json must export ./cordis.patch.yml");
check(pkg.exports?.["./package.json"] === "./package.json", "package.json must export ./package.json");
check(pkg.exports?.["./tool"] === void 0, "package.json must not export ./tool");
check(pkg.dsh?.bundle?.patch === "./cordis.patch.yml", "dsh.bundle.patch must point at ./cordis.patch.yml");
check(pkg.dsh?.client?.platform === "web", "dsh.client.platform must be web");
check(Object.keys(pkg.dependencies ?? {}).length === 0, "package.json must declare no dependencies");
check(Object.keys(pkg.peerDependencies ?? {}).length === 0, "package.json must declare no peerDependencies");

check(existsSync(join(REPO, "LICENSE")), "missing LICENSE");
if (existsSync(join(REPO, "icon.svg"))) {
	const iconBytes = statSync(join(REPO, "icon.svg")).size;
	check(iconBytes > 0 && iconBytes <= 256 * 1024, "icon.svg must be 1B..256KiB");
} else {
	problems.push("missing icon.svg");
}

for (const loc of ["locale/en.json", "locale/zh.json"]) {
	const raw = readText(loc);
	if (!raw) continue;
	try {
		const parsed = JSON.parse(raw);
		check(typeof parsed?.meta?.title === "string" && parsed.meta.title.trim() !== "", loc + " missing meta.title");
		check(typeof parsed?.meta?.description === "string" && parsed.meta.description.trim() !== "", loc + " missing meta.description");
	} catch (error) {
		problems.push(loc + " is not valid JSON: " + error.message);
	}
}

/* 2. Bundle patch */
const patch = readText("cordis.patch.yml");
check(patch.includes("id: script-schedule") && patch.includes(JSON.stringify(BUNDLE_NAME)), "cordis.patch.yml must insert script-schedule");
check(!patch.includes("disabled: true"), "cordis.patch.yml must not disable any upstream plugin");

/* 3. Host ESM modules & CLI syntax */
for (const rel of ["lib/index.js", "lib/scheduler.mjs", "scripts/job.mjs"]) {
	const full = join(REPO, rel);
	if (!existsSync(full)) {
		problems.push("missing " + rel);
		continue;
	}
	try {
		execFileSync(process.execPath, ["--check", full], { stdio: "pipe" });
	} catch (error) {
		problems.push(rel + " failed syntax check: " + String(error.stderr || error.message).trim());
	}
}

const indexText = readText("lib/index.js");
for (const needle of [
	"export function apply",
	"script_job_create",
	"script_job_list",
	"script_job_update",
	"script_job_run",
	"script_job_delete",
	"ScriptScheduler",
	"/api/script-jobs",
	"/api/script-jobs/update"
]) {
	check(indexText.includes(needle), "lib/index.js missing " + JSON.stringify(needle));
}
const hostImports = [...indexText.matchAll(/(?:from\s+|import\(\s*)["'](@deepseek-ai\/[^"']+)["']/g)].map((m) => m[1]);
check(hostImports.length === 0, "lib/index.js must not import " + hostImports.join(", "));

const schedulerText = readText("lib/scheduler.mjs");
check(!/^import[\s\S]*?from\s+["']@deepseek-ai/m.test(schedulerText), "lib/scheduler.mjs must not import @deepseek-ai");
check(schedulerText.includes("export function resolveScriptPath"), "lib/scheduler.mjs must export resolveScriptPath");

/* 4. Client browser bundle */
const clientText = readText("lib/client.js");
if (clientText) {
	try {
		new vm.Script(clientText, { filename: "lib/client.js" });
	} catch (error) {
		problems.push("lib/client.js failed parse check: " + error.message);
	}
	check(clientText.includes("window.__ModuleLoader__.load("), "lib/client.js must call window.__ModuleLoader__.load");
	check(clientText.includes(JSON.stringify(BUNDLE_NAME)), "lib/client.js must register module id " + BUNDLE_NAME);
	check(clientText.includes("exports.apply"), "lib/client.js must export apply");
	check(clientText.includes("exports.inject"), "lib/client.js must export inject");
	check(clientText.includes(".sjc-page"), "lib/client.js must include panel styles (.sjc-page)");
	check(!clientText.includes("__PANEL_CSS__"), "lib/client.js must not carry an unreplaced CSS placeholder");
	check(!/^\s*(import|export)\s/m.test(clientText), "lib/client.js must be a plain script, not an ES module");
	const requires = [...clientText.matchAll(/require\(["']([^"']+)["']\)/g)].map((m) => m[1]);
	for (const specifier of new Set(requires)) {
		check(STATIC_MODULES.has(specifier), "lib/client.js requires unsupported static module: " + specifier);
	}
}

/* 5. CLI points at lib/scheduler.mjs */
const jobCliText = readText("scripts/job.mjs");
check(jobCliText.includes("../lib/scheduler.mjs"), "scripts/job.mjs must import ../lib/scheduler.mjs");

if (problems.length > 0) {
	console.error("check failed:\n  - " + problems.join("\n  - "));
	process.exit(1);
}

console.log("check ok: manifest, locales, icon, cordis.patch.yml, lib/{index.js,scheduler.mjs,client.js}, scripts/job.mjs");
