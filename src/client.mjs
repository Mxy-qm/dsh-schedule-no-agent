/**
 * Browser half of the no-agent script schedule plugin (panel v3, styled).
 *
 * Loaded by the host module loader as a lazy CJS factory. Requires only the
 * shell static modules (react + ui-primitives); talks to its own
 * /api/script-jobs routes with a plain same-origin fetch. The built-in
 * Schedule panel and service are untouched.
 */
window.__ModuleLoader__.load({
	id: "@dsh-local/dsh-schedule-no-agent-bundle",
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;
		const React = require("react");
		const primitives = require("@deepseek-ai/dsh-client-ui-primitives/client");
		const h = React.createElement;

		/** Bumped together with package.json; the panel compares it with the host half. */
		const CLIENT_VERSION = "0.7.0";
		const PANEL_ID = "script-jobs";
		const API = "/api/script-jobs";
		const SEEN_KEY = "dsh.script-jobs.seenRuns.v1";
		const POLL_MS = 4000;
		const MONITOR_MS = 8000;

		/** Client context captured in apply; workspace navigation is resolved lazily from it. */
		let panelCtx;
		/** Declared uiWorkspace scope handle, set once the service exists. */
		let declaredNav;

		/* Inlined by scripts/build.mjs from src/panel.css; the live copy is fetched at mount. */
		const CSS = "__PANEL_CSS__";

		/** Resolve one primitives icon, falling back to an empty glyph. */
		const pickIcon = (name) => (primitives !== null && typeof primitives === "object" && typeof primitives[name] === "function" ? primitives[name] : null);
		const ICONS = {
			play: pickIcon("IconPlayOutlineRegular"),
			pause: pickIcon("IconPauseOutlineRegular"),
			trash: pickIcon("IconTrashOutlineRegular"),
			edit: pickIcon("IconEditOutlineRegular"),
			refresh: pickIcon("IconRefreshOutlineRegular"),
			copy: pickIcon("IconCopyOutlineRegular"),
			clock: pickIcon("IconClockOutlineRegular"),
			warning: pickIcon("IconWarningOutlineRegular"),
			check: pickIcon("IconCheckOutlineRegular"),
			close: pickIcon("IconCloseOutlineRegular"),
			loading: pickIcon("IconLoadingOutlineRegular")
		};

		function Glyph(props) {
			const component = ICONS[props.name];
			if (component === null || component === void 0) return null;
			return h(component, { size: props.size ?? 13 });
		}

		/* ── cron → 人话 ── */

		/** Expand one cron field into sorted values, or null when the field is invalid. */
		function expandCronField(text, min, max) {
			const values = new Set();
			for (const part of String(text).split(",")) {
				const [range, stepText] = part.split("/");
				const step = stepText === void 0 ? 1 : Number(stepText);
				if (!Number.isInteger(step) || step < 1) return null;
				let from;
				let to;
				if (range === "*") {
					from = min;
					to = max;
				} else if (range.includes("-")) {
					const bounds = range.split("-").map(Number);
					from = bounds[0];
					to = bounds[1];
				} else {
					const single = Number(range);
					if (!Number.isInteger(single)) return null;
					from = single;
					to = stepText === void 0 ? single : max;
				}
				if (!Number.isInteger(from) || !Number.isInteger(to) || from < min || to > max || from > to) return null;
				for (let value = from; value <= to; value += step) values.add(value);
			}
			return [...values].sort((left, right) => left - right);
		}

		const WEEK_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

		/** Describe the day scope of a cron expression, empty when it is every day. */
		function cronDayScope(doms, months, dows) {
			const parts = [];
			const monthText = months.length !== 12 ? months.join("、") + " 月" : "";
			if (monthText !== "") parts.push(monthText);
			if (doms.length !== 31) parts.push((monthText === "" ? "每月 " : "") + doms.join("、") + " 日");
			if (dows.length !== 7) {
				parts.push(dows.join(",") === "1,2,3,4,5" ? "工作日" : "每" + dows.map((day) => WEEK_NAMES[day]).join("、"));
			}
			return parts.join(" ");
		}

		/**
		 * Turn a five-field cron expression into a sentence, or null when it is too odd to describe.
		 * @param expression - the raw cron string.
		 * @returns e.g. "每天 07:25、17:25" / "工作日 08:20" / "每 15 分钟".
		 */
		function describeCron(expression) {
			const parts = String(expression).trim().split(/\s+/u);
			if (parts.length !== 5) return null;
			const minutes = expandCronField(parts[0], 0, 59);
			const hours = expandCronField(parts[1], 0, 23);
			const doms = expandCronField(parts[2], 1, 31);
			const months = expandCronField(parts[3], 1, 12);
			const rawDows = expandCronField(parts[4], 0, 7);
			if (minutes === null || hours === null || doms === null || months === null || rawDows === null) return null;
			const dows = [...new Set(rawDows.map((day) => (day === 7 ? 0 : day)))].sort((left, right) => left - right);
			const dayScope = cronDayScope(doms, months, dows);
			const suffix = dayScope === "" ? "" : dayScope + " ";
			const allHours = hours.length === 24;

			const stepMatch = parts[0].match(/^\*\/(\d+)$/u);
			if (stepMatch !== null && allHours) return suffix + "每 " + String(Number(stepMatch[1])) + " 分钟";
			if (allHours && minutes.length === 60) return suffix + "每分钟";
			if (allHours && minutes.length === 1) return suffix + (minutes[0] === 0 ? "每小时整点" : "每小时第 " + String(minutes[0]) + " 分");
			if (allHours) return suffix + "每小时第 " + minutes.join("、") + " 分";

			const times = [];
			for (const hour of hours) for (const minute of minutes) times.push(String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0"));
			const scope = dayScope === "" ? "每天" : dayScope;
			return scope + " " + times.join("、");
		}

		function scheduleText(spec) {
			if (spec === null || typeof spec !== "object") return "未设置";
			if (spec.kind === "cron") {
				const human = describeCron(spec.expression);
				return human === null ? "Cron " + String(spec.expression) : human;
			}
			if (spec.kind === "daily") return "每天 " + String(spec.time || "");
			if (spec.kind === "every") return "每 " + String(spec.seconds || "") + " 秒";
			return String(spec.kind || "未知");
		}

		/** Raw expression kept for the hover hint. */
		function scheduleRaw(spec) {
			return spec !== null && typeof spec === "object" && spec.kind === "cron" ? String(spec.expression) : void 0;
		}

		function pad2(value) { return String(value).padStart(2, "0"); }

		function timeText(iso) {
			if (typeof iso !== "string" || iso === "") return "";
			const at = new Date(iso);
			if (Number.isNaN(at.getTime())) return iso;
			return at.getFullYear() + "-" + pad2(at.getMonth() + 1) + "-" + pad2(at.getDate()) + " " + pad2(at.getHours()) + ":" + pad2(at.getMinutes()) + ":" + pad2(at.getSeconds());
		}

		function clockTime(iso) {
			if (typeof iso !== "string" || iso === "") return "";
			const at = new Date(iso);
			if (Number.isNaN(at.getTime())) return iso;
			return pad2(at.getHours()) + ":" + pad2(at.getMinutes()) + ":" + pad2(at.getSeconds());
		}

		function gapText(target, now) {
			if (typeof target !== "number" || Number.isNaN(target)) return "";
			const diff = target - now;
			const past = diff < 0;
			const seconds = Math.abs(diff) / 1000;
			if (seconds < 45) return past ? "刚刚" : "马上";
			let amount;
			if (seconds < 3600) amount = Math.round(seconds / 60) + " 分钟";
			else if (seconds < 86400) amount = Math.round(seconds / 3600) + " 小时";
			else amount = Math.round(seconds / 86400) + " 天";
			return past ? amount + "前" : amount + "后";
		}

		function durationText(ms) {
			if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
			if (ms < 1000) return ms + " 毫秒";
			if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + " 秒";
			const minutes = Math.floor(ms / 60000);
			const seconds = Math.round((ms - minutes * 60000) / 1000);
			return minutes + " 分 " + seconds + " 秒";
		}

		function clip(value, size) {
			const flat = String(value === void 0 || value === null ? "" : value).replace(/\s+/g, " ").trim();
			return flat.length > size ? flat.slice(0, size) + "…" : flat;
		}

		/** Latest record that actually ran: a skip note is not a run. */
		function realRun(runs) {
			for (const run of runs ?? []) if (run.skipped !== true) return run;
			return void 0;
		}

		/** Latest "these instants were skipped" note, if any. */
		function skipNote(runs) {
			for (const run of runs ?? []) if (run.skipped === true) return run;
			return void 0;
		}

		function shortStamp(iso) {
			if (typeof iso !== "string" || iso === "") return "";
			const at = new Date(iso);
			if (Number.isNaN(at.getTime())) return iso;
			return pad2(at.getMonth() + 1) + "-" + pad2(at.getDate()) + " " + pad2(at.getHours()) + ":" + pad2(at.getMinutes());
		}

		/** One-line summary of a skip note, for the card. */
		function skipText(note) {
			const count = typeof note.missed === "number" ? note.missed : 1;
			const tail = count > 1 ? shortStamp(note.missedFrom) + " 起" : shortStamp(note.missedTo);
			return "错过 " + String(count) + " 次 · " + tail;
		}

		/** Full explanation of a skip note, for the drawer body and the copy button. */
		function skipBody(note) {
			const count = typeof note.missed === "number" ? note.missed : 1;
			const lines = ["DSH 当时没在运行，这些时间点没有执行："];
			if (count > 1) lines.push("  " + timeText(note.missedFrom) + " 起共 " + String(count) + " 次，最近一次 " + timeText(note.missedTo));
			else lines.push("  " + timeText(note.missedTo));
			lines.push("");
			lines.push("这条是启动时补记的说明，不是脚本输出；发现时间 " + timeText(note.at) + "。");
			return lines.join("\n");
		}

		/** Body of one history row: output for a run, explanation for a skip. */
		function runBody(run) {
			if (run === void 0) return "";
			if (run.skipped === true) return skipBody(run);
			return [run.stdout === "" ? "" : run.stdout, run.stderr === "" ? "" : "[stderr]\n" + run.stderr].filter((part) => part !== "").join("\n");
		}

		async function api(path, body) {
			const init = body === void 0
				? { method: "GET", credentials: "same-origin", cache: "no-store" }
				: { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
			const response = await fetch(path, init);
			const text = await response.text();
			let parsed;
			try { parsed = text === "" ? void 0 : JSON.parse(text); } catch { parsed = void 0; }
			if (!response.ok || (parsed !== void 0 && typeof parsed.error === "string")) {
				const detail = parsed !== void 0 && typeof parsed.error === "string" ? parsed.error : clip(text, 200);
				throw new Error(detail === "" ? "HTTP " + response.status : detail);
			}
			if (parsed === void 0) throw new Error("响应不是 JSON");
			return parsed;
		}

		async function copyText(value) {
			try { await navigator.clipboard.writeText(value); return true; } catch {}
			try {
				const area = document.createElement("textarea");
				area.value = value;
				area.style.position = "fixed";
				area.style.opacity = "0";
				document.body.append(area);
				area.select();
				const ok = document.execCommand("copy");
				area.remove();
				return ok === true;
			} catch { return false; }
		}

		/* ── sidebar badge store ── */

		const monitor = { state: { failed: 0, unseen: 0, running: 0, ready: false }, listeners: new Set(), timer: void 0 };

		function readSeen() {
			try {
				const raw = window.localStorage.getItem(SEEN_KEY);
				if (raw === null) return {};
				const parsed = JSON.parse(raw);
				return parsed !== null && typeof parsed === "object" ? parsed : {};
			} catch { return {}; }
		}

		function writeSeen(map) {
			try { window.localStorage.setItem(SEEN_KEY, JSON.stringify(map)); } catch {}
		}

		function publish(next) {
			const previous = monitor.state;
			if (previous.failed === next.failed && previous.unseen === next.unseen && previous.running === next.running && previous.ready === next.ready) return;
			monitor.state = next;
			for (const listener of monitor.listeners) { try { listener(); } catch {} }
		}

		function counts(data) {
			const seen = readSeen();
			let failed = 0;
			let unseen = 0;
			for (const job of data.jobs ?? []) {
				const last = job.runs.length > 0 ? job.runs[0] : void 0;
				if (last === void 0) continue;
				const ran = realRun(job.runs);
				if (ran !== void 0 && (ran.exitCode !== 0 || ran.timedOut === true)) failed += 1;
				/* A fresh skip note counts as unseen, so the dot still says "look at me". */
				if (String(last.at) > String(seen[job.id] ?? "")) unseen += 1;
			}
			return { failed, unseen, running: Array.isArray(data.running) ? data.running.length : 0, ready: true };
		}

		async function pump() {
			try { publish(counts(await api(API))); } catch {}
		}

		function subscribeMonitor(listener) {
			monitor.listeners.add(listener);
			if (monitor.timer === void 0) {
				void pump();
				monitor.timer = window.setInterval(() => { void pump(); }, MONITOR_MS);
			}
			return () => {
				monitor.listeners.delete(listener);
				if (monitor.listeners.size === 0 && monitor.timer !== void 0) {
					window.clearInterval(monitor.timer);
					monitor.timer = void 0;
				}
			};
		}

		function monitorSnapshot() { return monitor.state; }

		/** Terminal prompt glyph ("> _"), drawn here so the sidebar entry does not reuse another panel's icon. */
		function ScriptJobsGlyph(props) {
			const size = typeof props.size === "number" ? props.size : 18;
			return h("svg", {
				width: size,
				height: size,
				viewBox: "0 0 16 16",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.5,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": "true",
				focusable: "false"
			},
				h("path", { d: "M4.2 5L6.9 8L4.2 11" }),
				h("path", { d: "M8.5 11H12.4" }));
		}

		function ScriptJobsIcon(props) {
			const badge = React.useSyncExternalStore(subscribeMonitor, monitorSnapshot);
			const size = typeof props.size === "number" ? props.size : 18;
			const tone = badge.running > 0 ? "#4c8bf5" : badge.failed > 0 ? "#d1242f" : badge.unseen > 0 ? "#d29922" : "";
			const pulse = badge.running > 0;
			return h("span", { style: { position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center", width: size, height: size } },
				h(ScriptJobsGlyph, { size }),
				tone === "" ? null : h("span", { className: "sjc-dot" + (pulse ? " sjc-dot--pulse" : ""), style: { background: tone } }));
		}

		function Button(props) {
			const variant = props.variant === "primary" ? " sjc-btn--primary" : props.variant === "danger" ? " sjc-btn--danger" : "";
			return h("button", { type: "button", className: "sjc-btn" + variant, disabled: props.disabled === true, onClick: props.onClick, title: props.title },
				props.glyph === void 0 ? null : h(Glyph, { name: props.glyph, size: 13 }), props.children);
		}

		function Chip(props) {
			const tone = props.tone === "ok" || props.tone === "bad" || props.tone === "warn" ? " sjc-chip--" + props.tone : "";
			return h("span", { className: "sjc-chip" + tone }, props.children);
		}

		function Badge(props) {
			const tone = props.tone === "off" || props.tone === "bad" || props.tone === "warn" || props.tone === "run" ? " sjc-badge--" + props.tone : " sjc-badge--ok";
			return h("span", { className: "sjc-badge" + tone, title: props.title }, props.children);
		}

		/** Inline button group: no native popup, so it always matches the panel colors. */
		function ChoiceRow(props) {
			return h("div", { className: "sjc-choice" }, props.options.map((option) => h("button", {
				key: option.value,
				type: "button",
				className: "sjc-btn" + (option.value === props.value ? " sjc-btn--primary" : ""),
				onClick: () => props.onChange(option.value)
			}, option.label)));
		}

		function EditForm(props) {
			const job = props.job;
			const [title, setTitle] = React.useState(job.title);
			const [scriptPath, setScriptPath] = React.useState(job.scriptPath);
			const [interpreter, setInterpreter] = React.useState(job.interpreter);
			const [timeoutValue, setTimeoutValue] = React.useState(String(job.timeoutSeconds));
			const [kind, setKind] = React.useState(job.schedule !== null && typeof job.schedule === "object" ? job.schedule.kind : "cron");
			const [expression, setExpression] = React.useState(job.schedule.kind === "cron" ? job.schedule.expression : "0 * * * *");
			const [time, setTime] = React.useState(job.schedule.kind === "daily" ? job.schedule.time : "09:00");
			const [seconds, setSeconds] = React.useState(String(job.schedule.kind === "every" ? job.schedule.seconds : 300));
			const [sessionId, setSessionId] = React.useState(job.sessionId === null || job.sessionId === void 0 ? "" : String(job.sessionId));
			const [error, setError] = React.useState("");
			const [saving, setSaving] = React.useState(false);
			const save = async () => {
				setSaving(true);
				setError("");
				const payload = { id: job.id, title, scriptPath, interpreter, timeoutSeconds: Number(timeoutValue), sessionId: sessionId.trim() };
				if (kind === "cron") payload.schedule = { kind, expression };
				else if (kind === "daily") payload.schedule = { kind, time };
				else payload.schedule = { kind, seconds: Number(seconds) };
				const failure = await props.onSave(payload);
				if (failure !== "") setError(failure);
				setSaving(false);
			};
			return h("div", { className: "sjc-form" },
				h("div", { className: "sjc-field", style: { marginTop: 0 } },
					h("span", { className: "sjc-label" }, "标题"),
					h("input", { className: "sjc-input sjc-input--grow", value: title, onChange: (event) => setTitle(event.target.value) })),
				h("div", { className: "sjc-field" },
					h("span", { className: "sjc-label" }, "脚本"),
					h("input", { className: "sjc-input sjc-input--grow sjc-input--mono", value: scriptPath, onChange: (event) => setScriptPath(event.target.value) })),
				h("div", { className: "sjc-field" },
					h("span", { className: "sjc-label" }, "会话"),
					h("input", { className: "sjc-input sjc-input--grow sjc-input--mono", placeholder: "会话 id，可留空（只作归属标记，不投递消息）", value: sessionId, onChange: (event) => setSessionId(event.target.value) })),
				h("div", { className: "sjc-field" },
					h("span", { className: "sjc-label" }, "解释器"),
					h(ChoiceRow, {
						value: interpreter,
						onChange: setInterpreter,
						options: [{ value: "python", label: "Python" }, { value: "bash", label: "Bash" }]
					})),
				h("div", { className: "sjc-field" },
					h("span", { className: "sjc-label" }, "超时"),
					h("input", { className: "sjc-input", style: { width: 90 }, type: "number", min: 1, max: 3600, value: timeoutValue, onChange: (event) => setTimeoutValue(event.target.value) }),
					h("span", { className: "sjc-sub" }, "秒")),
				h("div", { className: "sjc-field" },
					h("span", { className: "sjc-label" }, "频率"),
					h("div", { className: "sjc-row" },
						h(ChoiceRow, {
							value: kind,
							onChange: setKind,
							options: [{ value: "cron", label: "Cron" }, { value: "daily", label: "每天" }, { value: "every", label: "间隔" }]
						}),
						kind === "cron" ? h("input", { className: "sjc-input sjc-input--mono", style: { width: 190 }, value: expression, onChange: (event) => setExpression(event.target.value) }) : null,
						kind === "daily" ? h("input", { className: "sjc-input", style: { width: 90 }, placeholder: "HH:MM", value: time, onChange: (event) => setTime(event.target.value) }) : null,
						kind === "every" ? h("input", { className: "sjc-input", style: { width: 90 }, type: "number", min: 60, value: seconds, onChange: (event) => setSeconds(event.target.value) }) : null,
						kind === "every" ? h("span", { className: "sjc-sub" }, "秒") : null,
						kind === "cron" ? h("span", { className: "sjc-sub" }, "分 时 日 月 周") : null)),
				error === "" ? null : h("div", { className: "sjc-form-error" }, error),
				h("div", { className: "sjc-actions", style: { marginTop: 12 } },
					h(Button, { variant: "primary", disabled: saving, glyph: "check", onClick: () => { void save(); } }, saving ? "保存中…" : "保存"),
					h(Button, { disabled: saving, onClick: props.onCancel }, "取消")));
		}

		/** Short readable form of a session id ("session-a1b2c3d4-..." -> "a1b2c3d4"). */
		function shortSession(id) {
			const text = String(id);
			const match = text.match(/^session-([0-9a-f]{8})/iu);
			return match === null ? text.slice(0, 8) : match[1];
		}

		/** Resolve the workspace navigation service now; it may not exist when the panel mounts. */
		function workspaceNav() {
			if (declaredNav !== void 0 && declaredNav !== null) return declaredNav;
			const ctx = panelCtx;
			if (ctx === void 0 || ctx === null) return void 0;
			try {
				const direct = ctx.uiWorkspace;
				if (direct !== void 0 && direct !== null) return direct;
			} catch {}
			try {
				const looked = typeof ctx.get === "function" ? ctx.get("uiWorkspace") : void 0;
				if (looked !== void 0 && looked !== null) return looked;
			} catch {}
			return void 0;
		}

		/** Open one session in the app; reports why it failed instead of failing silently. */
		function openSession(sessionId) {
			const nav = workspaceNav();
			if (nav === void 0) return { ok: false, reason: "拿不到 uiWorkspace 服务" };
			if (typeof nav.openSession !== "function") return { ok: false, reason: "uiWorkspace 没有 openSession" };
			try {
				nav.openSession(sessionId);
				return { ok: true };
			} catch (error) {
				return { ok: false, reason: String(error && error.message || error) };
			}
		}

		function baseName(file) {
			const parts = String(file).split(/[\\/]/u);
			return parts.length > 0 && parts[parts.length - 1] !== "" ? parts[parts.length - 1] : String(file);
		}

		function dirName(file) {
			const text = String(file);
			const index = text.search(/[\\/][^\\/]*$/u);
			return index < 0 ? "" : text.slice(0, index);
		}

		/** Right-side sheet: run history with inline accordion, never in the page flow. */
		function RunDrawer(props) {
			const job = props.job;
			const runs = job.runs;
			const [open, setOpen] = React.useState(typeof props.index === "number" ? props.index : 0);
			const copyTarget = runs[open] !== void 0 ? runs[open] : runs[0];
			const copyBody = runBody(copyTarget);
			React.useEffect(() => {
				const onKey = (event) => { if (event.key === "Escape") props.onClose(); };
				window.addEventListener("keydown", onKey);
				return () => { window.removeEventListener("keydown", onKey); };
			}, []);
			return h("div", { className: "sjc-drawer" },
				h("div", { className: "sjc-drawer-head" },
					h("span", { className: "sjc-drawer-title" }, job.title || job.id),
					h("span", { className: "sjc-drawer-meta" }, "最近 " + String(runs.length) + " 条记录"),
					h("span", { className: "sjc-spacer" }),
					h(Button, { glyph: "copy", onClick: () => { void copyText(copyBody).then((copied) => props.onCopied(copied)); } }, "复制输出"),
					h(Button, { glyph: "close", onClick: props.onClose }, "关闭")),
				h("div", { className: "sjc-drawer-body" }, runs.map((run, index) => {
					const isOpen = index === open;
					const skipped = run.skipped === true;
					const ok = skipped !== true && run.exitCode === 0 && run.timedOut !== true;
					const body = runBody(run);
					return h("div", { key: String(index), className: "sjc-drawer-item" + (isOpen ? " sjc-drawer-item--open" : "") },
						h("button", { type: "button", className: "sjc-drawer-row", onClick: () => setOpen(isOpen ? -1 : index) },
							h("span", { className: "sjc-drawer-row-time" }, skipped ? shortStamp(run.missedTo) : timeText(run.at)),
							skipped
								? h("span", { className: "sjc-drawer-row-flag sjc-drawer-row-flag--warn" }, "跳过 " + String(run.missed) + " 次")
								: h("span", { className: "sjc-drawer-row-flag" + (ok ? " sjc-drawer-row-flag--ok" : " sjc-drawer-row-flag--bad") }, run.timedOut === true ? "超时" : "退出码 " + String(run.exitCode)),
							typeof run.durationMs === "number" ? h("span", { className: "sjc-drawer-row-flag" }, durationText(run.durationMs)) : null,
							run.manual === true ? h("span", { className: "sjc-drawer-row-flag" }, "手动") : null,
							h("span", { className: "sjc-drawer-row-hint" }, isOpen ? "收起" : "展开")),
						isOpen
							? h("div", { className: "sjc-drawer-item-body" },
								body === "" ? h("div", { className: "sjc-drawer-empty" }, "这次运行没有输出（静默 tick）") : h("pre", { className: "sjc-drawer-pre" }, body))
							: null);
				})));
		}

		function JobCard(props) {
			const job = props.job;
			const running = props.running === true;
			const last = realRun(job.runs);
			const note = skipNote(job.runs);
			const failed = last !== void 0 && (last.exitCode !== 0 || last.timedOut === true);
			const elapsed = running && typeof props.runningSince === "number" ? Math.max(0, Math.round((props.serverNow - props.runningSince) / 1000)) : 0;
			const fresh = props.fresh === true;
			const tone = failed ? " sjc-card--bad" : running ? " sjc-card--run" : fresh ? " sjc-card--new" : "";
			const lastTone = last === void 0 ? "none" : failed ? "bad" : "ok";
			const lastText = last === void 0
				? "从未运行"
				: "上次 " + (failed ? "失败" : "成功") + " · " + gapText(Date.parse(last.at), props.serverNow)
					+ (typeof last.durationMs === "number" ? " · " + durationText(last.durationMs) : "")
					+ (last.manual ? " · 手动" : "");
			const output = last === void 0 ? "" : last.stdout !== "" ? last.stdout : last.stderr;
			const noteTitle = note === void 0 ? "" : skipBody(note);
			return h("div", { className: "sjc-card" + tone },
				h("div", { className: "sjc-card-head" },
					h("div", { className: "sjc-card-title" },
						h("span", { className: "sjc-name" }, job.title || job.id),
						fresh ? h(Badge, { tone: "warn", title: "这个任务有一次你还没看过的新运行" }, "新运行") : null,
						job.enabled !== true ? h(Badge, { tone: "off" }, "已暂停") : null,
						running ? h(Badge, { tone: "run" }, "运行中") : null,
						failed ? h(Badge, { tone: "bad" }, "上次失败") : null),
					h("div", { className: "sjc-when" },
						h("span", { className: "sjc-when-label" }, job.nextAt === null ? "无下次运行" : "下次"),
						job.nextAt === null ? null : h("span", { className: "sjc-when-value" }, String(job.nextAtLocal)),
						job.nextAt === null ? null : h("span", { className: "sjc-when-gap" }, gapText(job.nextAt, props.serverNow)))),
				h("div", { className: "sjc-facts" },
					h("span", { className: "sjc-fact", title: scheduleRaw(job.schedule) }, scheduleText(job.schedule)),
					h("span", { className: "sjc-fact" }, job.interpreter === "python" ? "Python" : "Bash"),
					h("span", { className: "sjc-fact" }, "超时 " + String(job.timeoutSeconds) + " 秒"),
					h("span", { className: "sjc-fact sjc-fact--" + lastTone }, lastText),
					note === void 0 ? null : h("span", { className: "sjc-fact sjc-fact--warn", title: noteTitle }, skipText(note))),
				h("div", { className: "sjc-file", title: job.scriptPath },
					h("span", { className: "sjc-file-name" }, baseName(job.scriptPath)),
					h("span", { className: "sjc-file-path" }, dirName(job.scriptPath)),
					job.sessionId === null || job.sessionId === void 0
						? null
						: h("button", { type: "button", className: "sjc-session", title: "打开会话 " + job.sessionId, onClick: () => props.onSession(job) }, "来自会话 " + shortSession(job.sessionId))),
				output === ""
					? null
					: h("button", { type: "button", className: "sjc-lastout", title: "在右侧查看完整输出", onClick: () => props.onHistory(job) },
						h("span", { className: "sjc-lastout-label" }, "最近输出"),
						h("span", { className: "sjc-lastout-text" }, clip(output, 400))),
				h("div", { className: "sjc-actions" },
					h(Button, { variant: "primary", disabled: props.pending === true || running, glyph: running ? "loading" : "play", onClick: () => props.onRun(job) }, running ? "运行中 " + String(elapsed) + " 秒" : "立即执行"),
					h(Button, { disabled: props.pending === true, glyph: job.enabled === true ? "pause" : "play", onClick: () => props.onToggle(job) }, job.enabled === true ? "暂停" : "启用"),
					h(Button, { disabled: props.pending === true, glyph: "edit", onClick: () => props.onEdit(job) }, "编辑"),
					props.confirming === true
						? h(Button, { variant: "danger", disabled: props.pending === true, glyph: "trash", onClick: () => props.onDelete(job) }, "确认删除")
						: h(Button, { disabled: props.pending === true, glyph: "trash", onClick: () => props.onConfirm(job) }, "删除"),
					h("span", { className: "sjc-spacer" }),
					last !== void 0 ? h(Button, { glyph: "copy", onClick: () => props.onCopy(job) }, "复制输出") : null,
					job.runs.length > 0 ? h(Button, { glyph: "clock", onClick: () => props.onHistory(job) }, "运行记录 " + String(job.runs.length)) : null),
				props.editing === true ? h(EditForm, { key: job.id, job, onSave: props.onSave, onCancel: props.onCancelEdit }) : null);
		}

		function ScriptJobsPage() {
			const [view, setView] = React.useState({ status: "loading", data: void 0, error: "" });
			const [pending, setPending] = React.useState("");
			const [notice, setNotice] = React.useState("");
			const [editingId, setEditingId] = React.useState("");
			const [confirmId, setConfirmId] = React.useState("");
			const [inspect, setInspect] = React.useState(void 0);
			const [freshIds, setFreshIds] = React.useState([]);
			const [fetchedAt, setFetchedAt] = React.useState(Date.now());
			const [, setTick] = React.useState(0);
			const alive = React.useRef(true);
			React.useEffect(() => {
				alive.current = true;
				return () => { alive.current = false; };
			}, []);
			const flash = (message) => {
				setNotice(message);
				window.setTimeout(() => { if (alive.current) setNotice(""); }, 6000);
			};
			const load = React.useCallback(async () => {
				try {
					const data = await api(API);
					if (!alive.current) return;
					setView({ status: "ready", data, error: "" });
					setFetchedAt(Date.now());
					const seen = readSeen();
					let changed = false;
					const arrived = [];
					for (const job of data.jobs ?? []) {
						const last = job.runs.length > 0 ? job.runs[0] : void 0;
						if (last === void 0) continue;
						/* Anything newer than the last visit is marked, so the dot on the
						   sidebar has a name once the panel is open. */
						if (String(last.at) > String(seen[job.id] ?? "")) arrived.push(job.id);
						if (String(seen[job.id] ?? "") !== String(last.at)) { seen[job.id] = last.at; changed = true; }
					}
					if (changed) { writeSeen(seen); void pump(); }
					if (arrived.length > 0) setFreshIds((previous) => Array.from(new Set([...previous, ...arrived])));
				} catch (error) {
					if (!alive.current) return;
					const message = String(error && error.message || error);
					setView((previous) => ({ status: "error", data: previous.data, error: message }));
				}
			}, []);
			React.useEffect(() => {
				void load();
				const timer = window.setInterval(() => { void load(); }, POLL_MS);
				return () => { window.clearInterval(timer); };
			}, [load]);
			const data = view.data;
			const hostVersion = data !== void 0 && typeof data.hostVersion === "string" ? data.hostVersion : "";
			const jobs = data !== void 0 && Array.isArray(data.jobs) ? data.jobs : [];
			const runningIds = data !== void 0 && Array.isArray(data.running) ? data.running : [];
			React.useEffect(() => {
				if (runningIds.length === 0) return;
				const ticker = window.setInterval(() => setTick((value) => value + 1), 1000);
				return () => { window.clearInterval(ticker); };
			}, [runningIds.length]);
			const serverNow = data !== void 0 && typeof data.now === "number" ? data.now + (Date.now() - fetchedAt) : Date.now();
			const applySnapshot = (snapshot) => {
				setView({ status: "ready", data: snapshot, error: "" });
				setFetchedAt(Date.now());
				void pump();
			};
			const fail = (error) => { if (alive.current) flash("操作失败：" + String(error && error.message || error)); };
			const run = async (job) => {
				setPending(job.id);
				setNotice("");
				try {
					const result = await api(API + "/run", { id: job.id });
					if (!alive.current) return;
					if (result.snapshot !== void 0) applySnapshot(result.snapshot);
					flash(result.busy === true ? "已经在运行：" + job.title : "已开始执行：" + job.title);
				} catch (error) { fail(error); } finally { if (alive.current) setPending(""); }
			};
			const toggle = async (job) => {
				setPending(job.id);
				setNotice("");
				try {
					const result = await api(API + "/toggle", { id: job.id, enabled: job.enabled !== true });
					if (!alive.current) return;
					if (result.snapshot !== void 0) applySnapshot(result.snapshot);
					flash((job.enabled === true ? "已暂停：" : "已启用：") + job.title);
				} catch (error) { fail(error); } finally { if (alive.current) setPending(""); }
			};
			const confirmDelete = (job) => {
				setConfirmId(job.id);
				window.setTimeout(() => { if (alive.current) setConfirmId((current) => (current === job.id ? "" : current)); }, 4000);
			};
			const remove = async (job) => {
				setPending(job.id);
				setConfirmId("");
				setNotice("");
				try {
					const result = await api(API + "/delete", { id: job.id });
					if (!alive.current) return;
					if (result.snapshot !== void 0) applySnapshot(result.snapshot);
					flash("已删除：" + job.title);
				} catch (error) { fail(error); } finally { if (alive.current) setPending(""); }
			};
			const saveJob = async (payload) => {
				setPending(payload.id);
				try {
					const result = await api(API + "/update", payload);
					if (!alive.current) return "";
					if (result.snapshot !== void 0) applySnapshot(result.snapshot);
					setEditingId("");
					flash("已保存：" + (payload.title || payload.id));
					return "";
				} catch (error) {
					return String(error && error.message || error);
				} finally { if (alive.current) setPending(""); }
			};
			const copyOutput = async (job) => {
				const target = realRun(job.runs);
				if (target === void 0) return;
				const ok = await copyText(runBody(target));
				flash(ok ? "已复制最近一次输出" : "复制失败，可能被浏览器拦了");
			};
			const enabledJobs = jobs.filter((job) => job.enabled === true && typeof job.nextAt === "number");
			const nextAt = enabledJobs.length > 0 ? Math.min(...enabledJobs.map((job) => job.nextAt)) : void 0;
			const failedJobs = jobs.filter((job) => { const ran = realRun(job.runs); return ran !== void 0 && (ran.exitCode !== 0 || ran.timedOut === true); });
			const missedJobs = jobs.filter((job) => job.runs.length > 0 && job.runs[0].skipped === true);
			const nextJob = nextAt === void 0 ? void 0 : enabledJobs.find((job) => job.nextAt === nextAt);
			const inspected = inspect === void 0 || inspect === null ? void 0 : jobs.find((job) => job.id === inspect.id);
			return h("div", { className: "sjc-page" },
				h("div", { className: "sjc-inner" },
					h("div", { className: "sjc-head" },
						h("span", { className: "sjc-title" }, "脚本任务"),
						h("span", { className: "sjc-sub" }, "无模型调用 · 独立存储与定时器"),
						h("span", { className: "sjc-spacer" }),
						h(Button, { glyph: "refresh", onClick: () => { void load(); } }, "刷新")),
					h("div", { className: "sjc-chips" },
						h(Chip, null, "共 " + String(jobs.length) + " 个任务"),
						failedJobs.length > 0 ? h(Chip, { tone: "bad" }, String(failedJobs.length) + " 个上次失败") : h(Chip, { tone: "ok" }, "无失败任务"),
						missedJobs.length > 0 ? h(Chip, { tone: "warn" }, String(missedJobs.length) + " 个错过运行") : null,
						runningIds.length > 0 ? h(Chip, { tone: "warn" }, String(runningIds.length) + " 个运行中") : null,
						nextJob === void 0 ? h(Chip, null, "没有待运行任务") : h(Chip, null, "下次 " + gapText(nextAt, serverNow) + "（" + String(nextJob.nextAtLocal) + "）"),
						hostVersion === "" ? null : hostVersion === CLIENT_VERSION ? h(Chip, null, "v" + CLIENT_VERSION) : h(Chip, { tone: "bad" }, "宿主 v" + hostVersion + " ≠ 面板 v" + CLIENT_VERSION)),
					view.status === "error" ? h("div", { className: "sjc-notice", style: { color: "#f0616b", borderColor: "rgba(240,97,107,.4)", background: "rgba(240,97,107,.08)" } }, "读取失败：" + view.error) : null,
					hostVersion !== "" && hostVersion !== CLIENT_VERSION
						? h("div", { className: "sjc-notice", style: { color: "#ff7b84", borderColor: "rgba(255,123,132,.45)", background: "rgba(255,123,132,.10)" } },
							"宿主半边还是 v" + hostVersion + "，面板已是 v" + CLIENT_VERSION + "。完全退出 DSH（托盘 → 退出）再启动才会加载新宿主代码；只刷新页面或只关窗口不行。")
						: null,
					notice !== "" ? h("div", { className: "sjc-notice" }, h(Glyph, { name: "check", size: 13 }), notice) : null,
					view.status === "loading" && data === void 0 ? h("div", { className: "sjc-empty", style: { marginTop: 18 } }, "正在读取…") : null,
					data !== void 0 && jobs.length === 0 ? h("div", { className: "sjc-empty", style: { marginTop: 18 } }, "还没有脚本任务。可以让对话里的 script_job_create 工具创建，或用仓库里的 scripts/job.mjs add 建一条。") : null,
					jobs.length > 0 ? h("div", { className: "sjc-list" }, jobs.map((job) => h(JobCard, {
						key: job.id,
						job,
						running: runningIds.indexOf(job.id) >= 0,
						runningSince: data !== void 0 && data.runningSince !== void 0 ? data.runningSince[job.id] : void 0,
						serverNow,
						pending: pending === job.id,
						editing: editingId === job.id,
						confirming: confirmId === job.id,
						fresh: freshIds.indexOf(job.id) >= 0,
						onHistory: (target) => {
							setInspect({ id: target.id, index: 0 });
							setFreshIds((previous) => previous.filter((id) => id !== target.id));
						},
						onSession: (target) => { const outcome = openSession(target.sessionId); if (!outcome.ok) flash("打不开会话：" + outcome.reason + " —— " + target.sessionId); },
						onRun: (target) => { void run(target); },
						onToggle: (target) => { void toggle(target); },
						onEdit: (target) => { setEditingId(target.id); },
						onCancelEdit: () => { setEditingId(""); },
						onSave: saveJob,
						onConfirm: confirmDelete,
						onDelete: (target) => { void remove(target); },
						onCopy: (target) => { void copyOutput(target); },
					}))) : null,
					inspected !== void 0 && inspected.runs.length > 0
						? h(RunDrawer, {
							key: inspected.id,
							job: inspected,
							index: 0,
							onClose: () => { setInspect(void 0); },
							onCopied: (copied) => { flash(copied ? "已复制这次输出" : "复制失败，可能被浏览器拦了"); }
						})
						: null));
		}

		/** Inject the stylesheet once per mount, then add the panel and its sidebar entry. */
		function apply(ctx) {
			panelCtx = ctx;
			try {
				ctx.inject(["uiWorkspace"], (scope) => {
					try { declaredNav = scope.uiWorkspace; } catch {}
				});
			} catch {}
			ctx.effect(() => {
				const style = document.createElement("style");
				style.setAttribute("data-script-schedule", "panel");
				style.textContent = CSS;
				document.head.append(style);
				let live = true;
				/* The stylesheet is also served live, so tuning it only needs a page refresh. */
				fetch(API + "/panel.css", { credentials: "same-origin", cache: "no-store" })
					.then((response) => (response.ok ? response.text() : ""))
					.then((text) => { if (live && typeof text === "string" && text.indexOf(".sjc-page") >= 0) style.textContent = text; })
					.catch(() => {});
				return () => { live = false; style.remove(); };
			}, "script-schedule: panel styles");
			ctx.effect(function* scriptSchedulePanel() {
				yield ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 11, label: () => "脚本任务" }, ScriptJobsIcon));
				yield ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, ScriptJobsPage));
			}, "script-schedule: panel");
		}

		exports.apply = apply;
		exports.inject = ["slots"];
		return module.exports;
	}
});