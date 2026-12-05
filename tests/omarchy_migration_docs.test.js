import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { readChangelogHistory } from "./changelog_history.js";

const root = path.resolve(import.meta.dir, "..");

describe("Omarchy migration documentation", () => {
	it("accurately documents all v4-gated helpers and hyprctl dispatch semantics", () => {
		const changelog = readChangelogHistory(root);
		expect(changelog.replace(/\s+/g, " ")).toContain(
			"Migration, workspaces, hyprmoncfg, and plugin helpers gate on the installed Omarchy major version.",
		);
		expect(changelog.replace(/\s+/g, " ")).toContain(
			"On Omarchy 4, `hyprctl dispatch` evaluates its argument as Lua, so `haoshoku-special-workspace` now emits `hl.dsp.*` Lua expressions instead of the legacy `dispatch <name> <args>` form, which is a parse error on v4; dispatch failures now propagate as script failures rather than being masked.",
		);
		expect(changelog.replace(/\s+/g, " ")).toContain(
			"The default Omarchy plugin set is now eight plugins: `tmn73.calendar`, `crmne.mpris`, `dorneles.lock-keys`, and `hass` were dropped, while `io.github.thetrueferret.decent-workspaces`, `dizziee.system-stats`, and `robzolkos.agent-usage` were added, the first and last displacing the stock `omarchy.workspaces` and `omarchy.agents` widgets.",
		);
	});

	it("documents an XDG-aware, rollback-safe live hyprmoncfg retirement runbook", () => {
		const doc = fs.readFileSync(
			path.join(root, "README", "omarchy-workspaces.md"),
			"utf8",
		);
		const runbook = doc.slice(
			doc.indexOf("## Retire hyprmoncfg for Omarchy 4.6 native monitors"),
		);
		expect(runbook).toStartWith("## Retire hyprmoncfg");
		for (const term of [
			// biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell expansion in the runbook
			'STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/omarchy/monitors"',
			"HYPRLAND_INSTANCE_SIGNATURE",
			"sha256sum",
			".absent",
			"$HYPR/monitors.lua",
			"$HYPR/hyprmoncfg-monitors.lua",
			"$HYPR/hyprland.lua",
			"$STATE_DIR/settings",
			"hyprctl monitors -j",
			"systemctl --user disable --now hyprmoncfgd.service",
			"omarchy plugin disable crmne.hyprmoncfg",
			"omarchy_monitor_panel_settings = false",
			"GDK_SCALE",
			"dbus-update-activation-environment",
			"vrr",
			"rotate 90",
			"omarchy-hyprland-monitor-layout",
			"hyprctl reload",
			"hyprctl configerrors",
			"**Rollback**",
		])
			expect(runbook, term).toContain(term);
		expect(doc).not.toContain("hyprmoncfg apply");
		expect(doc).not.toContain("configs/hyprmoncfg");
	});

	it("keeps the hyprmoncfg retirement backup fail-closed and its rollback complete", () => {
		const doc = fs.readFileSync(
			path.join(root, "README", "omarchy-workspaces.md"),
			"utf8",
		);
		const runbook = doc.slice(
			doc.indexOf("## Retire hyprmoncfg for Omarchy 4.6 native monitors"),
		);
		const at = (term) => {
			const index = runbook.indexOf(term);
			expect(index, term).toBeGreaterThan(-1);
			return index;
		};
		// Backup fails closed: strict shell, verified copies, parseable snapshots.
		for (const term of [
			"set -euo pipefail",
			'cmp -s -- "$f" "$BACKUP/$name"',
			'jq -e \'type == "array" and length > 0\' "$BACKUP/hyprctl-monitors.json"',
			"jq -e 'length > 0' \"$BACKUP/plugins.json\"",
			'jq -e \'.bar.layout | type == "object"\' "$BACKUP/shell.json"',
			"sha256sum -c SHA256SUMS",
			"BACKUP OK",
		])
			at(term);
		expect(runbook).not.toContain("2>&1 || true");
		expect(at("BACKUP OK")).toBeLessThan(
			at("systemctl --user disable --now hyprmoncfgd.service"),
		);
		// Rollback restores bar placement, inline settings and each service state.
		for (const term of [
			"hyprmoncfg-bar.json",
			"omarchy plugin enable crmne.hyprmoncfg --section",
			"omarchy bar move crmne.hyprmoncfg --section",
			"omarchy bar set crmne.hyprmoncfg",
			"systemctl --user enable hyprmoncfgd.service",
			"systemctl --user start hyprmoncfgd.service",
		])
			at(term);
		// GDK_SCALE is verified after reload and propagated as an explicit value.
		expect(
			at(
				'dbus-update-activation-environment --systemd GDK_SCALE="$GDK_SCALE_VERIFIED"',
			),
		).toBeGreaterThan(at("hyprctl configerrors"));
		expect(runbook).not.toContain(
			"dbus-update-activation-environment GDK_SCALE`",
		);
		for (const term of [
			"activation-env",
			'GDK_SCALE="$GDK_SCALE_PRIOR"',
			"systemctl --user unset-environment GDK_SCALE",
		])
			at(term);
	});

	it("documents the Omarchy plugin manifest in common/CLAUDE.md", () => {
		const commonDocs = fs.readFileSync(
			path.join(root, "common", "CLAUDE.md"),
			"utf8",
		);
		expect(commonDocs).toContain("`omarchy-plugins.json`");
		expect(commonDocs).toContain("Omarchy plugin");
	});
});
