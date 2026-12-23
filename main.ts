import {
	App,
	Editor,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	moment,
} from 'obsidian';
import { EditorState } from '@codemirror/state';
import {
	appHasDailyNotesPluginLoaded,
	createDailyNote,
	getAllDailyNotes,
	getDailyNoteSettings,
} from 'obsidian-daily-notes-interface';
import { isHeading } from './src/logic';
import type { Ctx } from './src/logic';
import { createFilter } from './src/filter';
import { doneText } from './src/completion';
import {
	collectMissing,
	collectOpen,
	editLines,
	insertCarried,
	linkMigrated,
	markMigrated,
	parseTerms,
	splitLines,
} from './src/carry';
import type { CarryCtx } from './src/carry';
import { markRenderedStamps, stampHighlighter } from './src/stamp-style';

interface TimelogSettings {
	logFormat: string;
	alwaysBullet: boolean;
	stampCompletion: boolean;
	completionDateFormat: string;
	completionDuration: boolean;
	autoAddDateHeading: boolean;
	subtleTimestamps: boolean;
	carryOverNotes: number;
	carryOverFilter: string;
}

interface DailyNotes {
	earlier: { file: TFile; fileDate: string }[];
	todayFile: TFile | null;
	today: moment.Moment;
	todayDate: string;
	// Link to today's note
	dest: string;
}

const DEFAULT_SETTINGS: TimelogSettings = {
	logFormat: 'HH:mm:ss',
	alwaysBullet: true,
	stampCompletion: true,
	completionDateFormat: '',
	completionDuration: true,
	autoAddDateHeading: true,
	subtleTimestamps: false,
	carryOverNotes: 1,
	carryOverFilter: '',
};

const DEFAULT_HEADER_FORMAT = 'YYYY-MM-DD';

export default class TimelogPlugin extends Plugin {
	settings: TimelogSettings;

	dailyNoteFormat: string = DEFAULT_HEADER_FORMAT;
	statusBarItemEl: HTMLElement;

	async onload() {
		await this.loadSettings();

		const dailySettings = getDailyNoteSettings();
		this.dailyNoteFormat = dailySettings?.format || DEFAULT_HEADER_FORMAT;

		this.registerEditorExtension(
			EditorState.transactionFilter.of(createFilter(() => this.ctx())),
		);

		const isStamp = (text: string) => this.isStamp(text);
		this.registerEditorExtension(stampHighlighter(isStamp));
		this.registerMarkdownPostProcessor((el) => markRenderedStamps(el, isStamp));
		this.applySubtle();

		this.statusBarItemEl = this.addStatusBarItem();
		this.statusBarItemEl.hide();
		this.updateStatusBar();

		this.registerEvent(
			this.app.workspace.on('active-leaf-change', () => this.updateStatusBar()),
		);
		this.registerEvent(
			this.app.workspace.on('editor-change', (editor) => this.updateStatusBar(editor)),
		);

		this.addCommand({
			id: 'start-log-entry',
			name: 'Start log entry',
			editorCallback: (editor: Editor) => {
				const date = moment().format(this.dailyNoteFormat);
				const bullet = this.settings.alwaysBullet ? '- ' : '';
				editor.replaceSelection(`## [[${date}]]\n${bullet}**${this.now()}**: `);
				this.updateStatusBar(editor);
			},
		});

		this.addCommand({
			id: 'jump-to-latest-log-header',
			name: 'Jump to latest log header',
			editorCallback: (editor: Editor) => {
				const targetLine = this.findLatestDatedHeader(editor);
				if (targetLine === null) {
					new Notice('No dated headers found');
					return;
				}

				const desiredLine = targetLine + 1;
				if (desiredLine >= editor.lineCount()) {
					const headerText = editor.getLine(targetLine);
					editor.replaceRange('\n', {
						line: targetLine,
						ch: headerText.length,
					});
				}

				const cursorLine = Math.min(targetLine + 1, editor.lineCount() - 1);
				const cursor = { line: cursorLine, ch: 0 };
				editor.setCursor(cursor);
				editor.scrollIntoView({ from: cursor, to: cursor }, true);
			},
		});

		this.addCommand({
			id: 'carry-over-open-tasks',
			name: 'Carry over open tasks to today',
			callback: () => this.carryOver(),
		});

		this.addCommand({
			id: 'restore-carried-tasks',
			name: 'Restore carried tasks to today',
			callback: () => this.restoreCarried(),
		});

		this.addSettingTab(new TimelogSettingTab(this.app, this));
	}

	onunload() {
		document.body.removeClass('timeseq-subtle');
	}

	applySubtle() {
		document.body.toggleClass('timeseq-subtle', this.settings.subtleTimestamps);
	}

	ctx(): Ctx {
		return {
			headerDate: (line) => this.extractHeaderDate(line)?.format(this.dailyNoteFormat) ?? null,
			isStamp: (text) => this.isStamp(text),
			now: () => this.now(),
			today: () => moment().format(this.dailyNoteFormat),
			alwaysBullet: this.settings.alwaysBullet,
			autoHeading: this.settings.autoAddDateHeading,
			stampCompletion: this.settings.stampCompletion,
			doneStamp: (date, time) => this.doneStamp(date, time),
			isDoneStamp: (text) => this.isStamp(text),
		};
	}

	timeFormat(): string {
		return this.settings.logFormat || DEFAULT_SETTINGS.logFormat;
	}

	completionDateFormat(): string {
		// Daily note formats may include folders ("YYYY/MM-MMMM/YYYY-MM-DD"); keep the file name part
		return this.settings.completionDateFormat || this.dailyNoteFormat.split('/').pop() || DEFAULT_HEADER_FORMAT;
	}

	datedFormat(): string {
		return `${this.completionDateFormat()} ${this.timeFormat()}`;
	}

	// Plain time, or date + time as written on carried-over tasks
	isStamp(text: string): boolean {
		return moment(text, this.timeFormat(), true).isValid() || moment(text, this.datedFormat(), true).isValid();
	}

	doneStamp(date: string | null, time: string): string {
		const timeFormat = this.timeFormat();
		let start: moment.Moment | null = moment(time, this.datedFormat(), true);
		if (!start.isValid()) {
			start = date ? moment(`${date} ${time}`, `${this.dailyNoteFormat} ${timeFormat}`, true) : null;
			if (start && !start.isValid()) start = null;
		}
		return doneText(start, moment(), {
			timeFormat,
			dateFormat: this.completionDateFormat(),
			duration: this.settings.completionDuration,
		});
	}

	carryCtx(): CarryCtx {
		return {
			isStamp: (text) => this.isStamp(text),
			headerDate: (line) => this.extractHeaderDate(line)?.format(this.dailyNoteFormat) ?? null,
			datedStamp: (date, time) => {
				if (moment(time, this.datedFormat(), true).isValid()) return time;
				const d = moment(date, this.dailyNoteFormat, true);
				return d.isValid() ? `${d.format(this.completionDateFormat())} ${time}` : time;
			},
		};
	}

	// Today's note and the earlier ones within "Notes to look back", oldest first
	findDailyNotes(): DailyNotes | null {
		if (!appHasDailyNotesPluginLoaded()) {
			new Notice('Timeseq: enable the Daily notes core plugin first');
			return null;
		}
		const fileFormat = this.dailyNoteFormat.split('/').pop() || DEFAULT_HEADER_FORMAT;
		const today = moment().startOf('day');
		let earlier: { file: TFile; date: moment.Moment }[] = [];
		let todayFile: TFile | null = null;
		try {
			// The typings say IDailyNote[], but it returns a record of files
			const notes = getAllDailyNotes() as unknown as Record<string, TFile>;
			for (const file of Object.values(notes)) {
				const date = moment(file.basename, fileFormat, true);
				if (!date.isValid()) continue;
				if (date.isSame(today, 'day')) todayFile = file;
				else if (date.isBefore(today)) earlier.push({ file, date });
			}
		} catch {
			new Notice('Timeseq: daily notes folder not found');
			return null;
		}
		if (!earlier.length) {
			new Notice('Timeseq: no earlier daily note found');
			return null;
		}
		earlier.sort((x, y) => x.date.valueOf() - y.date.valueOf());
		const count = this.settings.carryOverNotes;
		if (count > 0) earlier = earlier.slice(-count);

		const todayDate = today.format(this.dailyNoteFormat);
		const name = today.format(fileFormat);
		return {
			earlier: earlier.map(({ file, date }) => ({ file, fileDate: date.format(this.dailyNoteFormat) })),
			todayFile,
			today,
			todayDate,
			dest: todayDate === name ? `[[${todayDate}]]` : `[[${todayDate}|${name}]]`,
		};
	}

	async openNote(file: TFile) {
		if (this.app.workspace.getActiveFile() !== file) {
			await this.app.workspace.getLeaf(false).openFile(file);
		}
	}

	async carryOver() {
		const notes = this.findDailyNotes();
		if (!notes) return;
		const { earlier, todayDate, dest } = notes;

		const cctx = this.carryCtx();
		const terms = parseTerms(this.settings.carryOverFilter);
		const sources: { file: TFile; fileDate: string }[] = [];
		const carried: string[] = [];
		let tasks = 0;
		for (const { file, fileDate } of earlier) {
			const r = collectOpen(splitLines(await this.app.vault.read(file)), fileDate, cctx, terms);
			if (!r.carried.length) continue;
			sources.push({ file, fileDate });
			carried.push(...r.carried);
			tasks += r.marked.length;
		}
		if (!carried.length) {
			new Notice('Timeseq: no open tasks to carry over');
			return;
		}

		const todayFile = notes.todayFile ?? (await createDailyNote(notes.today));
		// Insert first: if marking fails, tasks are duplicated instead of lost
		await this.app.vault.process(todayFile, (text) =>
			editLines(text, (lines) => insertCarried(lines, todayDate, carried, cctx)),
		);
		for (const { file, fileDate } of sources) {
			await this.app.vault.process(file, (text) =>
				editLines(text, (lines) => {
					for (const n of collectOpen(lines, fileDate, cctx, terms).marked) {
						lines[n] = markMigrated(lines[n], cctx.isStamp, dest);
					}
					return lines;
				}),
			);
		}

		await this.openNote(todayFile);
		const from = sources.length === 1 ? sources[0].file.basename : `${sources.length} notes`;
		new Notice(`Timeseq: carried ${tasks} open task(s) from ${from}`);
	}

	async restoreCarried() {
		const notes = this.findDailyNotes();
		if (!notes) return;
		const { earlier, todayDate, dest } = notes;

		const cctx = this.carryCtx();
		// The editor saves with a delay; without this, tasks just deleted would still be on disk
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const { view } = leaf;
			if (notes.todayFile && view instanceof MarkdownView && view.file === notes.todayFile) await view.save();
		}
		const sources: { file: TFile; fileDate: string; lines: string[] }[] = [];
		for (const { file, fileDate } of earlier) {
			sources.push({ file, fileDate, lines: splitLines(await this.app.vault.read(file)) });
		}
		const collect = (lines: string[], n: number, todayLines: string[]) =>
			collectMissing(lines, sources[n].fileDate, cctx, todayDate, todayLines, n === sources.length - 1);

		let tasks = 0;
		// Today's note as each source found it, to get the same result when linking
		let seen: string[][] = [];
		const restore = (todayLines: string[]) => {
			const restored: string[] = [];
			tasks = 0;
			seen = [];
			// Newest first: their tasks are lower in today's note and must be in place before the ones above
			for (let n = sources.length - 1; n >= 0; n--) {
				seen[n] = todayLines;
				const r = collect(sources[n].lines, n, todayLines);
				todayLines = r.today;
				restored.unshift(...r.restored);
				tasks += r.tasks;
			}
			return restored.length ? insertCarried(todayLines, todayDate, restored, cctx) : todayLines;
		};

		restore(notes.todayFile ? splitLines(await this.app.vault.read(notes.todayFile)) : []);
		if (!tasks) {
			new Notice('Timeseq: nothing to restore');
			return;
		}

		const todayFile = notes.todayFile ?? (await createDailyNote(notes.today));
		await this.app.vault.process(todayFile, (text) => editLines(text, restore));
		for (const [n, { file, lines }] of sources.entries()) {
			if (!collect(lines, n, seen[n]).linkLines.length) continue;
			await this.app.vault.process(file, (text) =>
				editLines(text, (current) => {
					for (const line of collect(current, n, seen[n]).linkLines) {
						current[line] = linkMigrated(current[line], cctx.isStamp, dest);
					}
					return current;
				}),
			);
		}

		await this.openNote(todayFile);
		new Notice(`Timeseq: restored ${tasks} task(s)`);
	}

	now(): string {
		return moment().format(this.timeFormat());
	}

	findLatestDatedHeader(editor: Editor): number | null {
		let latestLine: number | null = null;
		let latestDate: moment.Moment | null = null;
		const lines = editor.lineCount();

		for (let lineNumber = 0; lineNumber < lines; lineNumber++) {
			const parsed = this.extractHeaderDate(editor.getLine(lineNumber));
			if (!parsed) {
				continue;
			}

			if (!latestDate || parsed.isAfter(latestDate)) {
				latestDate = parsed;
				latestLine = lineNumber;
			}
		}

		return latestLine;
	}

	extractHeaderDate(line: string): moment.Moment | null {
		const trimmed = line.trim();
		if (!isHeading(trimmed)) {
			return null;
		}

		const content = trimmed.replace(/^#+\s*/, '').trim();
		const linkMatch = content.match(/\[\[(.+?)\]\]/);
		const linkContent = linkMatch ? linkMatch[1] : content;
		const dateText = linkContent.split('|')[0];
		const parsed = moment(dateText, this.dailyNoteFormat, true);

		return parsed.isValid() ? parsed : null;
	}

	updateStatusBar(editor?: Editor) {
		if (!this.statusBarItemEl) {
			return;
		}

		const activeEditor = editor ?? this.getActiveEditor();
		if (!activeEditor || !this.hasDatedHeader(activeEditor)) {
			this.statusBarItemEl.hide();
			return;
		}

		this.statusBarItemEl.show();
		this.statusBarItemEl.setText('Timeseq active');
	}

	getActiveEditor(): Editor | null {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		return view?.editor ?? null;
	}

	hasDatedHeader(editor: Editor): boolean {
		const lines = editor.lineCount();
		for (let lineNumber = 0; lineNumber < lines; lineNumber++) {
			if (this.extractHeaderDate(editor.getLine(lineNumber))) {
				return true;
			}
		}
		return false;
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

class TimelogSettingTab extends PluginSettingTab {
	plugin: TimelogPlugin;

	constructor(app: App, plugin: TimelogPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;

		containerEl.empty();

		new Setting(containerEl)
			.setName('Log format')
			.setDesc('Moment.js format of the timestamp, e.g. HH:mm:ss')
			.addMomentFormat((format) =>
				format
					.setDefaultFormat(DEFAULT_SETTINGS.logFormat)
					.setValue(this.plugin.settings.logFormat ?? DEFAULT_SETTINGS.logFormat)
					.onChange(async (value) => {
						this.plugin.settings.logFormat = value || DEFAULT_SETTINGS.logFormat;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Always use bullets')
			.setDesc('When pressing Enter on a line that is not a list item, start a bullet ("- ") before the timestamp')
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.alwaysBullet).onChange(async (value) => {
					this.plugin.settings.alwaysBullet = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName('Completion time on tasks')
			.setDesc('When a timestamped task is checked, append " ✅ <time>". Unchecking removes it.')
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.stampCompletion).onChange(async (value) => {
					this.plugin.settings.stampCompletion = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName('Date format')
			.setDesc('Moment.js format of the date written before the time when a task is finished on a later day, and on carried-over tasks. Empty uses the daily note file name format. Changing it later stops older dated stamps from being recognized.')
			.addMomentFormat((format) =>
				format
					.setPlaceholder(this.plugin.dailyNoteFormat.split('/').pop() ?? '')
					.setValue(this.plugin.settings.completionDateFormat)
					.onChange(async (value) => {
						this.plugin.settings.completionDateFormat = value.trim();
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Completion duration')
			.setDesc('Append how long the task took, e.g. " ✅ 13:50:16 (3h17m)".')
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.completionDuration).onChange(async (value) => {
					this.plugin.settings.completionDuration = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName('Subtle timestamps')
			.setDesc('Show timestamps smaller, lighter and not bold. Only changes how they look; the note text stays the same.')
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.subtleTimestamps).onChange(async (value) => {
					this.plugin.settings.subtleTimestamps = value;
					this.plugin.applySubtle();
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName('Auto-add date heading')
			.setDesc('Automatically add a new date heading when the date rolls over (e.g., after midnight)')
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.autoAddDateHeading).onChange(async (value) => {
					this.plugin.settings.autoAddDateHeading = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl).setName('Carry over open tasks').setHeading();

		new Setting(containerEl)
			.setName('Notes to look back')
			.setDesc('How many earlier daily notes the command scans. 1 = only the latest one. 0 = all of them (the first run may bring many old tasks).')
			.addText((text) =>
				text
					.setPlaceholder('1')
					.setValue(String(this.plugin.settings.carryOverNotes))
					.onChange(async (value) => {
						const n = Number.parseInt(value, 10);
						this.plugin.settings.carryOverNotes = Number.isNaN(n) || n < 0 ? 1 : n;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Only tasks containing')
			.setDesc('Comma-separated words or tags, e.g. "#urgent, buy". Case-insensitive. Empty carries every open task.')
			.addText((text) =>
				text
					.setPlaceholder('#urgent, buy')
					.setValue(this.plugin.settings.carryOverFilter)
					.onChange(async (value) => {
						this.plugin.settings.carryOverFilter = value;
						await this.plugin.saveSettings();
					}),
			);
	}
}
