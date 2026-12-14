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
	let inTable = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trim();
		if (line.startsWith("[")) inTable = true;
		if (!inTable) {
			lines[i] = lines[i].replace(
				/^([ \t]*model[ \t]*=[ \t]*)"superwhisper"(?=[ \t]*(?:#|\r?\n|$))/,
				'$1"large-v3-turbo"',
			);
		}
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
	if (!stat) return;
	if (!stat.isFile()) throw new Error(`Refusing to overwrite ${file}`);
	const original = fs.readFileSync(file, "utf8");
	const updated = migrate(original);
	if (updated === original) return;
	if (/"""|'''/.test(original))
		throw new Error(`Review multiline strings before migrating ${file}`);
	const backup = `${file}.bak.${Date.now()}`;
	fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
	const temporary = `${backup}.tmp`;
	fs.writeFileSync(temporary, updated, { flag: "wx", mode: stat.mode });
	fs.renameSync(temporary, file);
}
