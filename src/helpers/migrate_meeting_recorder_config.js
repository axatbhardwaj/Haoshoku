import path from "node:path";

const MANAGED_ACTION = [
	"[[action]]",
	'name = "Transcribe with Superwhisper"',
	'command = "haoshoku-meeting-superwhisper"',
];

// Recorder reads a line-oriented TOML subset. Preserve comments, whitespace,
// other tables and customized actions byte for byte.
function migrate(text) {
	const lines = text.split(/(?<=\n)/);
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trim();
		if (line !== "[[action]]") continue;
		if (
			!MANAGED_ACTION.every((expected, n) => lines[i + n]?.trim() === expected)
		)
			continue;
		const end = i + MANAGED_ACTION.length;
		let next = end;
		while (next < lines.length && /^(?:#|$)/.test(lines[next].trim())) next++;
		if (next === lines.length || lines[next].trim().startsWith("[")) {
			lines.fill("", i, end);
		}
	}
	return lines.join("");
}

export function migrateMeetingRecorderConfig(home, fs) {
	const file = path.join(home, ".config/omarchy-meeting-recorder/config.toml");
	const stat = fs.lstatSync(file, { throwIfNoEntry: false });
	if (!stat) return true;
	if (!stat.isFile()) throw new Error(`Refusing to overwrite ${file}`);
	const original = fs.readFileSync(file, "utf8");
	// Mirror the recorder's first model setting. A missing setting selects Cohere.
	const model = original
		.match(/^[ \t]*model[ \t]*=([^#\r\n]*)/m)?.[1]
		.trim()
		.replace(/^["']|["']$/g, "");
	const usesCohere = !model || model.toLowerCase() === "superwhisper";
	const updated = migrate(original);
	if (updated === original) return usesCohere;
	if (/"""|'''/.test(original))
		throw new Error(`Review multiline strings before migrating ${file}`);
	const backup = `${file}.bak.${Date.now()}`;
	fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
	const temporary = `${backup}.tmp`;
	fs.writeFileSync(temporary, updated, { flag: "wx", mode: stat.mode });
	fs.renameSync(temporary, file);
	return usesCohere;
}
