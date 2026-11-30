import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

// Runs inside VS Code (npm test). Plays what Claude Code does: the hook runs, then the file changes.

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor<T>(what: string, fn: () => Promise<T | undefined> | T | undefined): Promise<T> {
	for (let i = 0; i < 50; i++) {
		const value = await fn();
		if (value !== undefined) {
			return value;
		}
		await sleep(200);
	}
	throw new Error(`timed out waiting for ${what}`);
}

async function changeLenses(uri: vscode.Uri): Promise<vscode.CodeLens[]> {
	const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri) ?? [];
	return lenses.filter(l => l.command?.command === 'claudeInlineDiff.acceptHunk' || l.command?.command === 'claudeInlineDiff.rejectHunk');
}

async function run(lens: vscode.CodeLens): Promise<void> {
	await vscode.commands.executeCommand(lens.command!.command, ...lens.command!.arguments!);
}

suite('editor integration', () => {
	const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
	const hook = path.resolve(__dirname, '..', '..', 'hooks', 'snapshot.js');

	// What Claude Code does for an Edit: run the PreToolUse hook, then write the file.
	function claudeEdits(file: string, text: string, sessionId = 'other-chat') {
		execFileSync('node', [hook], {
			input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sessionId, cwd: root, tool_name: 'Edit', tool_input: { file_path: file } }),
		});
		fs.writeFileSync(file, text);
	}

	// What Claude Code does when it finishes a reply: run the Stop hook. Returns the message it shows.
	function claudeStops(sessionId: string): string | undefined {
		const out = execFileSync('node', [hook], { input: JSON.stringify({ hook_event_name: 'Stop', session_id: sessionId, cwd: root }) }).toString();
		return out ? JSON.parse(out).systemMessage : undefined;
	}

	async function openWithChanges(file: string): Promise<{ doc: vscode.TextDocument; lenses: vscode.CodeLens[] }> {
		const doc = await vscode.workspace.openTextDocument(file);
		await vscode.window.showTextDocument(doc);
		const lenses = await waitFor('Accept/Reject buttons', async () => {
			const found = await changeLenses(doc.uri);
			return found.length > 0 ? found : undefined;
		});
		return { doc, lenses };
	}

	const accept = (lenses: vscode.CodeLens[]) => lenses.find(l => l.command!.command === 'claudeInlineDiff.acceptHunk')!;
	const reject = (lenses: vscode.CodeLens[]) => lenses.find(l => l.command!.command === 'claudeInlineDiff.rejectHunk')!;

	suiteSetup(async () => {
		const config = process.env.CLAUDE_CONFIG_DIR;
		assert.ok(config && config.startsWith(os.tmpdir()), 'tests must not use the real ~/.claude folder');
		await vscode.extensions.getExtension('jaafar-shiha.claude-inline-diff')!.activate();
	});

	test('an open file shows Accept/Reject buttons above the change, and Accept keeps it', async () => {
		const file = path.join(root, 'lib', 'main_screen.dart');
		fs.writeFileSync(file, 'void main() {\n  run();\n}\n');
		const doc = await vscode.workspace.openTextDocument(file);
		await vscode.window.showTextDocument(doc);

		claudeEdits(file, "void main() {\n  debugPrint('Hello world');\n  run();\n}\n");

		const lenses = await waitFor('Accept/Reject buttons', async () => {
			const found = await changeLenses(doc.uri);
			return found.length > 0 ? found : undefined;
		});
		assert.deepStrictEqual(lenses.map(l => [l.range.start.line, l.command!.title]),
			[[1, '$(check) Accept ⌥⌘Y'], [1, '$(close) Reject ⌥⌘N']]);
		const all = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', doc.uri);
		assert.ok(all.some(l => l.command?.title.includes('Accept All')));

		await run(lenses[0]);

		assert.strictEqual((await changeLenses(doc.uri)).length, 0);
		assert.ok(doc.getText().includes('Hello world'));
	});

	test('Reject puts the original lines back in the file', async () => {
		const file = path.join(root, 'lib', 'other.dart');
		fs.writeFileSync(file, 'a\nb\nc\n');
		const doc = await vscode.workspace.openTextDocument(file);
		await vscode.window.showTextDocument(doc);

		claudeEdits(file, 'a\nB\nc\n');

		const lenses = await waitFor('Accept/Reject buttons', async () => {
			const found = await changeLenses(doc.uri);
			return found.length > 0 ? found : undefined;
		});
		await run(lenses.find(l => l.command!.command === 'claudeInlineDiff.rejectHunk')!);

		assert.strictEqual(fs.readFileSync(file, 'utf8'), 'a\nb\nc\n');
		assert.strictEqual((await changeLenses(doc.uri)).length, 0);
	});

	test('a copy saved by an older version still shows only the changed line, not the whole file', async () => {
		const file = path.join(root, 'lib', 'home_screen.dart');
		fs.writeFileSync(file, 'x\ny\n');
		claudeEdits(file, 'x\nhello\ny\n');
		// Older versions saved the copy without the .snapshot suffix.
		const snapshots = path.join(root, '.claude', 'inline-diff', 'snapshots', 'lib');
		fs.renameSync(path.join(snapshots, 'home_screen.dart.snapshot'), path.join(snapshots, 'home_screen.dart'));
		const doc = await vscode.workspace.openTextDocument(file);
		await vscode.window.showTextDocument(doc);

		const lenses = await waitFor('Accept/Reject buttons', async () => {
			const found = await changeLenses(doc.uri);
			return found.length > 0 ? found : undefined;
		});
		assert.deepStrictEqual(lenses.map(l => l.range.start.line), [1, 1]);
	});

	test('at the end of a reply, the chat lists only the files that reply changed, with their counts', async () => {
		const chat = 'chat-summary';
		const kept = path.join(root, 'lib', 'kept.dart');
		const undone = path.join(root, 'lib', 'undone.dart');
		fs.writeFileSync(kept, 'one\n');
		fs.writeFileSync(undone, 'two\n');
		claudeEdits(kept, 'one\nmore\n', chat);
		claudeEdits(undone, 'TWO\n', chat);

		assert.strictEqual(claudeStops(chat), [
			'Claude Inline Diff: this reply changed 2 files',
			'⏳ lib/kept.dart  +1',
			'⏳ lib/undone.dart  +1 −1',
			'Review them in the Claude Changes panel in VS Code.',
		].join('\n'));

		await run(accept((await openWithChanges(kept)).lenses));

		// The user's next message: Claude replies without editing anything.
		assert.strictEqual(claudeStops(chat), undefined, 'a reply that changed nothing lists nothing');

		const third = path.join(root, 'lib', 'third.dart');
		claudeEdits(third, 'x\n', chat);
		assert.strictEqual(claudeStops(chat), [
			'Claude Inline Diff: this reply changed 1 file',
			'⏳ lib/third.dart  +1, new file',
			'Also still waiting from earlier in this chat: 1 file.',
			'Review them in the Claude Changes panel in VS Code.',
		].join('\n'));
		await run(reject((await openWithChanges(undone)).lenses));
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	test('a file with some changes accepted and some rejected is listed as partly accepted', async () => {
		const chat = 'chat-partial';
		const file = path.join(root, 'lib', 'partial.dart');
		fs.writeFileSync(file, 'a\nb\nc\nd\ne\n');
		claudeEdits(file, 'A\nb\nc\nd\nE\n', chat);

		const first = await openWithChanges(file);
		await run(accept(first.lenses));
		await run(reject(await changeLenses(first.doc.uri)));

		assert.strictEqual(claudeStops(chat), [
			'Claude Inline Diff: this reply changed 1 file',
			'✅❌ lib/partial.dart (partly accepted: 1 kept, 1 undone)',
		].join('\n'));
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	test('a chat that only edits files outside set-up projects shows nothing', () => {
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-inline-diff-outside-'));
		const file = path.join(outside, 'x.txt');
		fs.writeFileSync(file, 'x\n');
		claudeEdits(file, 'y\n', 'chat-outside');
		assert.strictEqual(claudeStops('chat-outside'), undefined);
	});

	const withAutoOpen = async (body: () => Promise<void>) => {
		const config = vscode.workspace.getConfiguration('claudeInlineDiff');
		await config.update('autoOpenFiles', true, vscode.ConfigurationTarget.Workspace);
		try {
			await body();
		} finally {
			await config.update('autoOpenFiles', undefined, vscode.ConfigurationTarget.Workspace);
		}
	};

	test('by default, files Claude edits are not opened: the user stays in the chat', async () => {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		const file = path.join(root, 'lib', 'stay_closed.dart');
		fs.writeFileSync(file, 'int a = 1;\n');
		claudeEdits(file, 'int a = 2;\n');
		await waitFor('the change to be noticed', () => (api().pendingFiles().includes(file) ? true : undefined));
		await new Promise(r => setTimeout(r, 600));
		assert.strictEqual(vscode.window.tabGroups.all.flatMap(g => g.tabs).length, 0, 'no tab was opened');
		await api().panelActions.keep(file);
	});

	test('with auto-open on, a file Claude edits opens in the inline diff view, which gives way to the normal editor once reviewed', () => withAutoOpen(async () => {
		assert.strictEqual(vscode.workspace.getConfiguration('diffEditor').get('renderSideBySide'), false);
		assert.strictEqual(vscode.workspace.getConfiguration('diffEditor').get('codeLens'), true);

		const file = path.join(root, 'lib', 'sheet.dart');
		fs.writeFileSync(file, 'return SizedBox(\n  child: x,\n);\n');
		claudeEdits(file, 'return DraggableScrollableSheet(\n  child: x,\n);\n');

		const diffTab = () => vscode.window.tabGroups.all.flatMap(g => g.tabs).find(t =>
			t.input instanceof vscode.TabInputTextDiff && t.input.modified.fsPath === file);
		const tab = await waitFor('the diff view', diffTab);
		const input = tab.input as vscode.TabInputTextDiff;
		assert.strictEqual(input.original.scheme, 'claude-inline-diff-base');
		assert.strictEqual((await vscode.workspace.openTextDocument(input.original)).getText(), 'return SizedBox(\n  child: x,\n);\n');

		// The buttons are on the real file, which is the diff's right side.
		const lenses = await waitFor('Accept/Reject buttons', async () => {
			const found = await changeLenses(input.modified);
			return found.length > 0 ? found : undefined;
		});
		await run(accept(lenses));

		await waitFor('the diff view to close', () => (diffTab() ? undefined : true));
		assert.ok(vscode.window.tabGroups.all.flatMap(g => g.tabs).some(t =>
			t.input instanceof vscode.TabInputText && t.input.uri.fsPath === file), 'the file is open in a normal editor');
		assert.ok(fs.readFileSync(file, 'utf8').includes('DraggableScrollableSheet'));
	}));

	const diffTabOf = (file: string) => vscode.window.tabGroups.all.flatMap(g => g.tabs).find(t =>
		t.input instanceof vscode.TabInputTextDiff && t.input.modified.fsPath === file);
	const plainTabOf = (file: string) => vscode.window.tabGroups.all.flatMap(g => g.tabs).find(t =>
		t.input instanceof vscode.TabInputText && t.input.uri.fsPath === file);

	test('with auto-open on, the diff view opens even though the hook runs before Claude writes the file (real timing)', () => withAutoOpen(async () => {
		const file = path.join(root, 'lib', 'timing.dart');
		fs.writeFileSync(file, 'Text("old");\n');
		execFileSync('node', [hook], {
			input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'timing', cwd: root, tool_name: 'Edit', tool_input: { file_path: file } }),
		});
		// The extension sees the new manifest entry while the file is still unchanged...
		await new Promise(r => setTimeout(r, 600));
		assert.strictEqual(plainTabOf(file), undefined, 'nothing to show yet, so no plain editor either');
		// ...and only then does Claude's edit land.
		fs.writeFileSync(file, 'Text("new");\nText("more");\n');
		await waitFor('the diff view', () => diffTabOf(file));
		assert.strictEqual(plainTabOf(file), undefined);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	}));

	test('a file already open in a normal tab switches to the diff view when Claude changes it', async () => {
		const file = path.join(root, 'lib', 'open_already.dart');
		fs.writeFileSync(file, 'int a = 1;\n');
		await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file), { preview: false });
		claudeEdits(file, 'int a = 2;\nint b = 3;\n');
		await waitFor('the diff view', () => diffTabOf(file));
		await waitFor('the plain tab to close', () => (plainTabOf(file) ? undefined : true));

		// Leaving the diff view (VS Code's "Open File") isn't undone by the extension.
		await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
		await new Promise(r => setTimeout(r, 600));
		assert.ok(plainTabOf(file), 'the plain tab the user asked for stays');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	const api = () => vscode.extensions.getExtension('jaafar-shiha.claude-inline-diff')!.exports as {
		pendingFiles(): string[]; fileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined;
		panelModel(): { reply: { key: string; added: number; removed: number; state: string }[]; earlier: { key: string }[] };
		panelActions: { keep(p: string): Promise<void>; undo(p: string): Promise<void>; keepAll(p: string[]): Promise<void> };
	};

	test('files waiting for review get a badge in the Explorer, which goes once they are reviewed', async () => {
		const file = path.join(root, 'lib', 'badge.dart');
		fs.writeFileSync(file, 'var a = 1;\n');
		claudeEdits(file, 'var a = 2;\n');
		const uri = vscode.Uri.file(file);
		const badge = await waitFor('the badge', () => api().fileDecoration(uri));
		assert.strictEqual(badge.badge, '✦');
		assert.ok(badge.propagate, 'parent folders are marked too');
		assert.ok(api().pendingFiles().includes(file));

		const { lenses } = await openWithChanges(file);
		await run(reject(lenses));
		await waitFor('the badge to go', () => (api().fileDecoration(uri) ? undefined : true));
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	test('git commit is stopped while a staged file has unreviewed Claude changes, and the user keeps their own hook', async () => {
		const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
			{ cwd: root, encoding: 'utf8', stdio: 'pipe' });
		git('init', '-q');
		const hookFile = path.join(root, '.git', 'hooks', 'pre-commit');
		fs.writeFileSync(hookFile, '#!/bin/sh\necho "the user\'s own check"\n', { mode: 0o755 });
		await vscode.commands.executeCommand('claudeInlineDiff.setUpHook');
		const hookText = await waitFor('the commit guard', () => {
			const text = fs.readFileSync(hookFile, 'utf8');
			return text.includes('claude-inline-diff') ? text : undefined;
		});
		assert.ok(hookText.includes("the user's own check"), 'the existing hook is kept');

		const file = path.join(root, 'lib', 'commit_me.dart');
		fs.writeFileSync(file, 'final x = 1;\n');
		claudeEdits(file, 'final x = 2;\n');
		git('add', 'lib/commit_me.dart');
		let error: any;
		try {
			git('commit', '-q', '-m', 'unreviewed');
		} catch (err) {
			error = err;
		}
		assert.ok(error, 'the commit is stopped');
		assert.match(String(error.stderr), /commit stopped[\s\S]*lib\/commit_me\.dart/);

		const { lenses } = await openWithChanges(file);
		await run(accept(lenses));
		await waitFor('the review to finish', () => (api().pendingFiles().includes(file) ? undefined : true));
		git('add', 'lib/commit_me.dart');
		git('commit', '-q', '-m', 'reviewed'); // goes through now
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');

		// Turning the setting off takes the extension's lines out again, and only those.
		const settings = vscode.workspace.getConfiguration('claudeInlineDiff');
		await settings.update('blockCommitsWithPendingChanges', false, vscode.ConfigurationTarget.Workspace);
		await waitFor('the guard to be removed', () => (fs.readFileSync(hookFile, 'utf8').includes('claude-inline-diff') ? undefined : true));
		assert.strictEqual(fs.readFileSync(hookFile, 'utf8'), '#!/bin/sh\necho "the user\'s own check"\n');
		await settings.update('blockCommitsWithPendingChanges', undefined, vscode.ConfigurationTarget.Workspace);
	});

	test('a new Claude chat in the project is asked to explain each change before making it, unless turned off', async () => {
		const chatStarts = () => {
			const out = execFileSync('node', [hook], { input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'story', cwd: root, source: 'startup' }) }).toString();
			return out ? JSON.parse(out).hookSpecificOutput.additionalContext as string : undefined;
		};
		await vscode.commands.executeCommand('claudeInlineDiff.setUpHook');
		const settings = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json'), 'utf8'));
		assert.ok(JSON.stringify(settings.hooks.SessionStart).includes('claude-inline-diff-snapshot.js'), 'the hook runs when a chat starts');
		assert.match(chatStarts() ?? '', /Right before each Edit/);

		const config = vscode.workspace.getConfiguration('claudeInlineDiff');
		await config.update('explainEditsInChat', false, vscode.ConfigurationTarget.Workspace);
		await waitFor('the hook to be told', () => (/Right before each Edit/.test(chatStarts() ?? '') ? undefined : true));
		await config.update('explainEditsInChat', undefined, vscode.ConfigurationTarget.Workspace);
		await waitFor('the instruction to come back', () => chatStarts());
	});

	test('each edit must come after an explanation; one Claude only thought is shown in the chat', () => {
		const file = path.join(root, 'lib', 'story.dart');
		fs.writeFileSync(file, 'var a = 1;\n');
		const transcript = path.join(os.tmpdir(), `story-${Date.now()}.jsonl`);
		const say = (...entries: object[]) => fs.writeFileSync(transcript, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
		const prompt = { type: 'user', message: { role: 'user', content: 'Change a to 2' } };
		const edit = (id: string, msg: string) => ({ type: 'assistant', message: { id: msg, content: [{ type: 'tool_use', id, name: 'Edit', input: { file_path: file } }] } });
		const text = (msg: string, t: string) => ({ type: 'assistant', message: { id: msg, content: [{ type: 'text', text: t }] } });
		const thinking = (msg: string, t: string) => ({ type: 'assistant', message: { id: msg, content: [{ type: 'thinking', thinking: t }] } });
		const tryEdit = (id: string, sessionId = 'story-chat') => {
			const out = execFileSync('node', [hook], { input: JSON.stringify({
				hook_event_name: 'PreToolUse', session_id: sessionId, cwd: root, tool_name: 'Edit', tool_use_id: id,
				transcript_path: transcript, tool_input: { file_path: file },
			}) }).toString();
			return out ? JSON.parse(out) : {};
		};
		const sentBack = (out: any) => out.hookSpecificOutput?.permissionDecision === 'deny';

		// Explained in the reply: goes through quietly.
		say(prompt, text('m1', 'Now I will change a to 2, because the counter starts at 2.'), edit('t1', 'm1'));
		assert.deepStrictEqual(tryEdit('t1'), {});

		// A second edit with nothing said since the first: sent back with a reason.
		say(prompt, text('m1', 'Now I will change a to 2, because the counter starts at 2.'), edit('t1', 'm1'), edit('t2', 'm2'));
		const out = tryEdit('t2');
		assert.ok(sentBack(out));
		assert.match(out.hookSpecificOutput.permissionDecisionReason, /what you're about to change in lib\/story\.dart and why/);

		// Edits made together in one message share the explanation.
		say(prompt, text('m1', 'Now I will rename a in two places, so it matches the API.'), edit('t1', 'm1'), edit('t3', 'm1'));
		assert.deepStrictEqual(tryEdit('t3'), {});

		// Explained only in thinking: goes through, and the explanation is shown in the chat.
		say(prompt, thinking('m4', "I'm adding `signature`, the last request sent, so we skip sending the same one twice."), edit('t4', 'm4'));
		assert.strictEqual(tryEdit('t4').systemMessage, "✎ lib/story.dart: I'm adding `signature`, the last request sent, so we skip sending the same one twice.");

		// Never stuck: after two edits sent back in a row, the next goes through.
		say(prompt, edit('t5', 'm5'));
		assert.ok(sentBack(tryEdit('t5', 'stuck')));
		assert.ok(sentBack(tryEdit('t5', 'stuck')));
		assert.ok(!sentBack(tryEdit('t5', 'stuck')));
		fs.rmSync(transcript, { force: true });
	});

	test('the Claude Changes panel shows the last reply as boxes with counts, and its buttons keep or undo files', async () => {
		const chat = 'chat-panel';
		const older = path.join(root, 'lib', 'panel_older.dart');
		const one = path.join(root, 'lib', 'panel_one.dart');
		const two = path.join(root, 'lib', 'panel_two.dart');
		fs.writeFileSync(older, 'old\n');
		fs.writeFileSync(one, 'a\nb\n');
		fs.writeFileSync(two, 'x\n');
		claudeEdits(older, 'OLD\n', chat);
		claudeStops(chat);
		claudeEdits(one, 'a\nB\nc\n', chat);
		claudeEdits(two, 'y\n', chat);
		claudeStops(chat);

		const model = await waitFor('the panel to show the reply', () => {
			const m = api().panelModel();
			return m.reply.length === 2 && m.reply.every(f => f.state === 'pending') ? m : undefined;
		});
		assert.deepStrictEqual(model.reply.map(f => [f.key, f.added, f.removed, f.state]).sort(),
			[['lib/panel_one.dart', 2, 1, 'pending'], ['lib/panel_two.dart', 1, 1, 'pending']]);
		assert.ok(model.earlier.some(f => f.key === 'lib/panel_older.dart'), 'files from earlier replies still waiting are listed too');

		await api().panelActions.keep(one);
		await api().panelActions.undo(two);
		const after = api().panelModel();
		assert.deepStrictEqual(after.reply.map(f => [f.key, f.state]).sort(), [['lib/panel_one.dart', 'kept'], ['lib/panel_two.dart', 'undone']]);
		assert.strictEqual(fs.readFileSync(one, 'utf8'), 'a\nB\nc\n');
		assert.strictEqual(fs.readFileSync(two, 'utf8'), 'x\n');

		await api().panelActions.keepAll([older]);
		assert.ok(!api().panelModel().earlier.some(f => f.key === 'lib/panel_older.dart'));

		// The panel itself is registered and opens.
		await vscode.commands.executeCommand('claudeInlineDiff.lastReply.focus');
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	test('a new chat is also asked to split big changes into reviewable chunks, unless turned off', async () => {
		const chatStarts = () => {
			const out = execFileSync('node', [hook], { input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'chunks', cwd: root, source: 'startup' }) }).toString();
			return out ? JSON.parse(out).hookSpecificOutput.additionalContext as string : '';
		};
		assert.match(chatStarts(), /suggest splitting the work into chunks/);
		const config = vscode.workspace.getConfiguration('claudeInlineDiff');
		await config.update('workInChunks', false, vscode.ConfigurationTarget.Workspace);
		await waitFor('the hook to be told', () => (/chunks/.test(chatStarts()) ? undefined : true));
		assert.match(chatStarts(), /Right before each Edit/, 'the explain-each-change part stays');
		await config.update('workInChunks', undefined, vscode.ConfigurationTarget.Workspace);
	});

	test("Claude's own config folder (~/.claude) doesn't make the home folder a project", () => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
		const config = path.join(home, '.claude');
		fs.mkdirSync(path.join(config, 'inline-diff', 'sessions'), { recursive: true }); // the hook's chat records
		fs.mkdirSync(path.join(home, 'notes'));
		const file = path.join(home, 'notes', 'todo.md');
		fs.writeFileSync(file, 'a\n');
		const hookIn = (event: object) => execFileSync('node', [hook], {
			input: JSON.stringify(event), env: { ...process.env, CLAUDE_CONFIG_DIR: config },
		}).toString();

		assert.strictEqual(hookIn({ hook_event_name: 'SessionStart', session_id: 'home', cwd: home }), '', 'no instructions for a chat in the home folder');
		hookIn({ hook_event_name: 'PreToolUse', session_id: 'home', cwd: home, tool_name: 'Edit', tool_input: { file_path: file } });
		assert.ok(!fs.existsSync(path.join(config, 'inline-diff', 'manifest.json')), 'files in the home folder are not tracked');
		fs.rmSync(home, { recursive: true, force: true });
	});

	test('learning mode is on by default; the user switches it per chat with "learning mode off/on"', async () => {
		const chatStarts = () => JSON.parse(execFileSync('node', [hook], {
			input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'learn', cwd: root, source: 'startup' }),
		}).toString()).hookSpecificOutput.additionalContext as string;
		const say = (prompt: string, sessionId = 'learn') => JSON.parse(execFileSync('node', [hook], {
			input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: sessionId, cwd: root, prompt }),
		}).toString()).hookSpecificOutput.additionalContext as string;

		assert.match(chatStarts(), /When learning mode is ON:[\s\S]*ask the user what they would do/);
		assert.match(say('Add the checkout attribution'), /learning mode is ON in this chat\.$/);
		assert.match(say('learning mode off, I have to go'), /learning mode is OFF in this chat\. The user just switched it off/);
		assert.match(say('Now add the UI part'), /learning mode is OFF in this chat\.$/, 'it stays off for the rest of the chat');
		assert.match(say('Turn on learning mode please'), /learning mode is ON/);
		assert.match(say('Hello', 'another-chat'), /learning mode is ON/, 'other chats are not affected');

		// The setting chooses how new chats start.
		const config = vscode.workspace.getConfiguration('claudeInlineDiff');
		await config.update('learningMode', false, vscode.ConfigurationTarget.Workspace);
		await waitFor('the hook to be told', () => (/OFF/.test(say('Hi', 'third-chat')) ? true : undefined));
		await config.update('learningMode', undefined, vscode.ConfigurationTarget.Workspace);
		const settings = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json'), 'utf8'));
		assert.ok(JSON.stringify(settings.hooks.UserPromptSubmit ?? []).includes('claude-inline-diff-snapshot.js'), 'the hook runs on every message');
	});
});
