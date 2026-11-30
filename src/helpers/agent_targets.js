// Single configurable source (PROFILE.md) deployed verbatim to every harness.
// Claude reads CLAUDE.md, Codex/Opencode read AGENTS.md, Antigravity reads
// GEMINI.md as global rules. Shared by full sync and scoped patches.
export const AGENT_TARGETS = [
	{ src: "PROFILE.md", destDir: ".claude", dest: "CLAUDE.md" },
	{ src: "PROFILE.md", destDir: ".codex", dest: "AGENTS.md" },
	{
		src: "PROFILE.md",
		destDir: ".config/opencode",
		dest: "AGENTS.md",
	},
	{
		src: "PROFILE.md",
		destDir: ".gemini",
		dest: "GEMINI.md",
	},
];
