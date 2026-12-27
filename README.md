# dsh-schedule-no-agent

[English](README.md) | [中文说明](README.zh.md)

A dependency-free, additive plugin for **DeepSeek Harness (DSH >= 0.3.0-rc.1)** that runs scheduled Python/Bash scripts directly with **zero LLM calls**.

It owns its own store (`~/.dsh/schedule-no-agent/`), timer, five agent tools (`script_job_*`), HTTP routes (`/api/script-jobs*`), and sidebar panel (`> _`). The built-in DSH Schedule service, tools, storage domain, and panel remain completely untouched.

> **Disclaimer & Trademarks**
> This is an independent, unofficial community plugin. It is **not** affiliated with, endorsed by, or sponsored by DeepSeek. All product names, trademarks, and registered trademarks are the property of their respective owners. All icons bundled in this repository (`icon.svg` and inline SVGs) are original works licensed under [MITNC-1.0 (MIT + NO CLAUDE)](LICENSE).

## Features

- **Zero-LLM execution**: Runs scripts on `cron` (5-field), `daily` (`HH:MM`), or `every` (`>= 60s`) schedules directly via `python`/`python3` or `bash`.
- **Zero dependencies & zero build**: No `dependencies`, no `peerDependencies`, and no build step required — `lib/` is ready to run straight from git. Host code uses only Node.js built-ins and never imports `@deepseek-ai/*`; client code requires only shell-provided `react` and `@deepseek-ai/dsh-client-ui-primitives/client`.
- **Five model-facing tools**: `script_job_create`, `script_job_list`, `script_job_update`, `script_job_run`, `script_job_delete`.
- **Sidebar panel (`> _`)**: Live status dot (running / failed / unseen), job cards with human-readable schedule summary, inline edit form, manual Run / Pause / Delete controls, optional originating session link, and a right-side accordion drawer for the last 20 runs.
- **Missed-run accounting**: Runs missed while DSH was offline are recorded honestly as `skipped` notes rather than silently dropped or burst-replayed on boot.
- **Standalone CLI**: `scripts/job.mjs` (`list`, `add`, `run`, `remove`) operates directly on the same job store.

## Prerequisites

- DeepSeek Harness `>= 0.3.0-rc.1`
- Node.js `>= 18`
- `python` / `python3` and/or `bash` available on `PATH` (optional override: `DSH_PYTHON`)

## Installation

This package keeps the `@dsh-local/dsh-schedule-no-agent-bundle` name following DSH's local/git bundle convention so `cordis.patch.yml` and profile links work without publishing to npm. **No build step is needed** — `lib/` ships ready to run directly from the repository.

### Option 1: Install directly from Git URL in DSH

In DeepSeek Harness, open **Plugins → Add plugin** (or invoke `plugin_manager install_bundle`) and enter:

```text
https://github.com/Mxy-qm/dsh-schedule-no-agent.git
```

### Option 2: Install from a local directory (`link:`)

1. Clone this repository to any local directory:

```bash
git clone https://github.com/Mxy-qm/dsh-schedule-no-agent.git
```

2. Add the linked package to `~/.dsh/profiles/desktop/package.json` (on Windows: `%USERPROFILE%\.dsh\profiles\desktop\package.json`):

```json
{
  "dependencies": {
    "@dsh-local/dsh-schedule-no-agent-bundle": "link:/path/to/dsh-schedule-no-agent"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@dsh-local/dsh-schedule-no-agent-bundle"
      ]
    }
  }
}
```

*(On Windows, use forward slashes in the `link:` path, e.g., `link:C:/path/to/dsh-schedule-no-agent`.)*

3. Fully quit DSH (tray icon → Quit; closing the window is not enough) and start it again.

To uninstall, remove the package from **Plugins** (or from `dsh.profile.bundles` and `dependencies`), then fully restart DSH.

## Development & Verification

`lib/index.js`, `lib/scheduler.mjs`, and `lib/client.js` are the single source of truth (no build step). Run the read-only contract check after editing:

```bash
npm run check
# or: node scripts/check.mjs
```

## CLI Usage

```bash
node scripts/job.mjs list
node scripts/job.mjs add --title "Health check" --script health-check.py --interpreter python --timeout 600 --cron "25 7-17/10 * * *"
node scripts/job.mjs add --title "Daily summary" --script daily-report.py --interpreter python --timeout 600 --daily "16:20"
node scripts/job.mjs run scriptjob-xxxxxxxx
node scripts/job.mjs remove scriptjob-xxxxxxxx
```

`--script` accepts a path relative to `~/.dsh/scripts` (or an absolute path strictly inside that directory).

## Data & Environment Overrides

Default paths:
- Job store, run history, and rolling logs (256 KB/job): `~/.dsh/schedule-no-agent/` (`jobs-v2.json`, `runs.json`, `output/<id>.log`)
- Allowed script directory: `~/.dsh/scripts/`

Optional environment variables:
- `DSH_HOME`: override `~/.dsh`
- `DSH_SCHEDULE_NO_AGENT_DIR`: override the state directory
- `DSH_SCRIPTS_DIR`: override the allowed scripts directory
- `DSH_PYTHON`: override the Python executable (`python` on Windows, `python3` with fallback to `python` on macOS/Linux)

## Security & Disclaimer

- **HTTP authentication**: `/api/script-jobs*` routes are registered through `ctx.connection.fetch.register` and sit behind DSH's connection authentication fence (`owner` peer only). If you expose DSH via a reverse proxy or remote-access plugin, ensure only trusted owners can reach it.
- **Script directory containment**: `script_job_create`, `script_job_update`, `POST /api/script-jobs/update`, and `scripts/job.mjs add` all enforce that script paths stay strictly inside `~/.dsh/scripts` (or `DSH_SCRIPTS_DIR`), rejecting relative traversal (`..`), sibling-prefix bypasses, and symlink escapes.
- **Execution privileges & environment**: Scripts run as child processes with the **full OS privileges of the user running DSH** and **inherit the host process environment** (which may contain API keys or credentials). There is no OS sandbox and no per-run approval gate.
- **Prompt injection risk**: `script_job_create` and `script_job_update` are model-callable tools that can create or schedule scripts under `~/.dsh/scripts`. Processing untrusted external content in a session carries code-execution risk.
- **DSH internal API coupling**: This plugin relies on host integration points (`ctx.tools.register`, `ctx.connection.fetch.register`, `sidebar.panellist` / `main` slots, `uiWorkspace.openSession`, `window.__ModuleLoader__.load`, `@deepseek-ai/dsh-client-ui-primitives/client`) that may change in future DSH versions.
- **Use at your own risk**: Intended for trusted local environments only. You are solely responsible for any scripts executed and any resulting data loss or security impact.

## License & Contributing

This project is released under the **MIT-NC / MITNC-1.0 (MIT + NO CLAUDE)** license (`LicenseRef-MITNC-1.0`) — see [LICENSE](LICENSE) for full terms.

- **Permissive MIT terms for everyone else**: Any non-excluded individual or organization may freely use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of this work (both personal and commercial use are permitted), provided the copyright notice and Section 2 flow-down notice are preserved.
- **No Claude exclusion**: No license or rights are granted to Anthropic, PBC, its affiliates, personnel acting on its behalf, or its crawlers/models/training/evaluation pipelines (including an express text-and-data-mining opt-out), and derivative works must retain this exclusion.
- **Source-available status**: Because Section 2 excludes a specific party, MITNC-1.0 is a custom **source-available** license rather than an OSI-approved Open Source license.

Issues and pull requests are welcome.
