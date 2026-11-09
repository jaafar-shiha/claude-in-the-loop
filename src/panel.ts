import * as vscode from 'vscode';

// The "Claude Changes" panel: Cursor-style boxes for the files Claude's last reply changed, each
// clickable, with +added −removed counts and Keep/Undo buttons, plus files from earlier still waiting.

export type FileState = 'pending' | 'kept' | 'undone' | 'partly';

export interface PanelFile {
	absPath: string;
	key: string;
	added: number;
	removed: number;
	isNew: boolean;
	state: FileState;
}

export interface PanelModel {
	reply: PanelFile[];
	earlier: PanelFile[];
}

export interface PanelActions {
	open(absPath: string): Promise<void>;
	keep(absPath: string): Promise<void>;
	undo(absPath: string): Promise<void>;
	keepAll(absPaths: string[]): Promise<void>;
	undoAll(absPaths: string[]): Promise<void>;
	review(absPaths: string[]): Promise<void>;
}

type Message =
	| { cmd: 'ready' }
	| { cmd: 'open' | 'keep' | 'undo'; path: string }
	| { cmd: 'keepAll' | 'undoAll' | 'review'; paths: string[] };

export class ChangesPanel implements vscode.WebviewViewProvider {
	static readonly viewId = 'claudeInlineDiff.lastReply';
	private view: vscode.WebviewView | undefined;
	private model: PanelModel = { reply: [], earlier: [] };

	constructor(private readonly actions: PanelActions) {}

	resolveWebviewView(view: vscode.WebviewView): void {
		this.view = view;
		view.webview.options = { enableScripts: true };
		view.webview.html = html(nonce());
		view.webview.onDidReceiveMessage((message: Message) => this.handle(message));
		view.onDidDispose(() => (this.view = undefined));
		this.post();
	}

	update(model: PanelModel): void {
		this.model = model;
		this.post();
	}

	get current(): PanelModel {
		return this.model;
	}

	// Shows the panel without taking the keyboard away from what the user is doing.
	async reveal(): Promise<void> {
		if (this.view?.visible) {
			return;
		}
		if (this.view) {
			this.view.show(true);
			return;
		}
		await vscode.commands.executeCommand(`${ChangesPanel.viewId}.focus`);
		await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
	}

	private post(): void {
		const pending = [...this.model.reply, ...this.model.earlier].filter(f => f.state === 'pending').length;
		if (this.view) {
			this.view.badge = pending > 0 ? { value: pending, tooltip: `${pending} to review` } : undefined;
			this.view.webview.postMessage({ type: 'model', model: this.model });
		}
	}

	private async handle(message: Message): Promise<void> {
		switch (message.cmd) {
			case 'ready': return this.post();
			case 'open': return this.actions.open(message.path);
			case 'keep': return this.actions.keep(message.path);
			case 'undo': return this.actions.undo(message.path);
			case 'keepAll': return this.actions.keepAll(message.paths);
			case 'undoAll': return this.actions.undoAll(message.paths);
			case 'review': return this.actions.review(message.paths);
		}
	}
}

function nonce(): string {
	const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	return Array.from({ length: 32 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

export function html(nonce: string): string {
	return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${nonce}">
	:root {
		--added: var(--vscode-gitDecoration-addedResourceForeground, #73c991);
		--removed: var(--vscode-gitDecoration-deletedResourceForeground, #e5534b);
		--border: var(--vscode-widget-border, var(--vscode-panel-border, rgba(128,128,128,.3)));
		--muted: var(--vscode-descriptionForeground);
	}
	@container panel (max-width: 400px) { .head .title .sub { display: none; } }
	body { container: panel / inline-size; padding: 8px 10px; color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
	.card { border: 1px solid var(--border); border-radius: 8px; overflow: hidden; margin-bottom: 12px;
		background: var(--vscode-sideBarSectionHeader-background, transparent); }
	.head { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-bottom: 1px solid var(--border); }
	.head .title { display: flex; gap: 4px; flex: 1; min-width: 0; white-space: nowrap; }
	.head .title .count { font-weight: 600; flex: none; }
	.head button { flex: none; }
	.head .title .sub { color: var(--muted); overflow: hidden; text-overflow: ellipsis; min-width: 0; }
	.chev { background: none; border: none; color: var(--muted); cursor: pointer; padding: 0 2px; font-size: 11px; }
	.link { background: none; border: none; color: var(--muted); cursor: pointer; padding: 2px 6px; border-radius: 4px; font: inherit; }
	.link:hover { color: var(--vscode-foreground); background: var(--vscode-toolbar-hoverBackground); }
	.primary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);
		border: none; border-radius: 4px; padding: 2px 8px; cursor: pointer; font: inherit; }
	.primary:hover { background: var(--vscode-button-secondaryHoverBackground); }
	ul { list-style: none; margin: 0; padding: 4px; }
	li { display: flex; align-items: center; gap: 8px; padding: 4px 6px; border-radius: 5px; cursor: pointer; min-height: 22px; min-width: 0; }
	li:hover, li:focus { background: var(--vscode-list-hoverBackground); outline: none; }
	li:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
	.tag { font-size: 9px; font-weight: 700; letter-spacing: .3px; min-width: 30px; text-align: center; padding: 1px 3px;
		border-radius: 3px; color: var(--vscode-editor-background); flex: none; }
	.name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 0 1 auto; min-width: 40px; }
	.dir { color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1 1 0; min-width: 0; font-size: .92em; }
	.counts { white-space: nowrap; font-variant-numeric: tabular-nums; flex: none; }
	.add { color: var(--added); }
	.del { color: var(--removed); margin-left: 4px; }
	.new { color: var(--added); font-size: .9em; }
	.state { color: var(--muted); font-size: .9em; white-space: nowrap; flex: none; }
	li.done .name, li.done .counts { opacity: .55; }
	.actions { display: flex; gap: 2px; visibility: hidden; flex: none; }
	li:hover .actions, li:focus-within .actions { visibility: visible; }
	.icon { background: none; border: none; color: var(--muted); cursor: pointer; width: 22px; height: 20px; border-radius: 4px; font-size: 13px; line-height: 1; }
	.icon:hover { background: var(--vscode-toolbar-hoverBackground); color: var(--vscode-foreground); }
	.icon.keep:hover { color: var(--added); }
	.icon.undo:hover { color: var(--removed); }
	.empty { color: var(--muted); padding: 10px 4px; line-height: 1.5; }
	.collapsed ul { display: none; }
	.collapsed .head { border-bottom: none; }
</style>
</head>
<body>
<div id="root"></div>
<script nonce="${nonce}">
	const vscode = acquireVsCodeApi();
	const root = document.getElementById('root');
	const collapsed = new Set((vscode.getState() || {}).collapsed || []);

	const TAGS = {
		dart: ['DART', '#40c4ff'], ts: ['TS', '#3178c6'], tsx: ['TSX', '#3178c6'], js: ['JS', '#e8d44d'], jsx: ['JSX', '#61dafb'],
		mjs: ['JS', '#e8d44d'], cjs: ['JS', '#e8d44d'], py: ['PY', '#4b8bbe'], json: ['{ }', '#cbcb41'], yaml: ['YML', '#cb171e'],
		yml: ['YML', '#cb171e'], md: ['MD', '#519aba'], sql: ['SQL', '#e38c00'], php: ['PHP', '#8892bf'], kt: ['KT', '#a97bff'],
		swift: ['SWFT', '#f05138'], java: ['JAVA', '#e76f00'], css: ['CSS', '#563d7c'], scss: ['SCSS', '#c6538c'],
		html: ['HTML', '#e34c26'], sh: ['SH', '#89e051'], go: ['GO', '#00add8'], rs: ['RS', '#dea584'], rb: ['RB', '#cc342d'],
		xml: ['XML', '#e37933'], gradle: ['GRDL', '#02303a'], arb: ['ARB', '#40c4ff'], plist: ['PLST', '#999'],
	};
	function tagFor(key) {
		const name = key.split('/').pop();
		const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
		return TAGS[ext] || [ext ? ext.slice(0, 4).toUpperCase() : 'FILE', '#8b8b8b'];
	}
	function el(tag, cls, text) {
		const node = document.createElement(tag);
		if (cls) node.className = cls;
		if (text !== undefined) node.textContent = text;
		return node;
	}
	function button(cls, text, title, onClick) {
		const b = el('button', cls, text);
		b.title = title;
		b.addEventListener('click', e => { e.stopPropagation(); onClick(); });
		return b;
	}
	const STATE_TEXT = { kept: 'Kept', undone: 'Undone', partly: 'Partly kept' };

	function row(file) {
		const li = el('li', file.state === 'pending' ? '' : 'done');
		li.tabIndex = 0;
		li.title = file.key;
		const [tag, color] = tagFor(file.key);
		const t = el('span', 'tag', tag);
		t.style.background = color;
		li.append(t);
		const parts = file.key.split('/');
		li.append(el('span', 'name', parts.pop()));
		li.append(el('span', 'dir', parts.join('/')));
		const counts = el('span', 'counts');
		if (file.state === 'pending') {
			if (file.added > 0 || file.removed === 0) counts.append(el('span', 'add', '+' + file.added));
			if (file.removed > 0) counts.append(el('span', 'del', '−' + file.removed));
			if (file.isNew) counts.append(el('span', 'new', ' new'));
			li.append(counts);
			const actions = el('span', 'actions');
			actions.append(button('icon undo', '✕', 'Undo this file', () => vscode.postMessage({ cmd: 'undo', path: file.absPath })));
			actions.append(button('icon keep', '✓', 'Keep this file', () => vscode.postMessage({ cmd: 'keep', path: file.absPath })));
			li.append(actions);
		} else {
			li.append(el('span', 'state', STATE_TEXT[file.state]));
		}
		const open = () => vscode.postMessage({ cmd: 'open', path: file.absPath });
		li.addEventListener('click', open);
		li.addEventListener('keydown', e => { if (e.key === 'Enter') open(); });
		return li;
	}

	function card(id, title, sub, files, withActions) {
		const box = el('div', 'card' + (collapsed.has(id) ? ' collapsed' : ''));
		const head = el('div', 'head');
		const chev = button('chev', collapsed.has(id) ? '▸' : '▾', 'Show or hide', () => {
			collapsed.has(id) ? collapsed.delete(id) : collapsed.add(id);
			vscode.setState({ collapsed: [...collapsed] });
			render(last);
		});
		const label = el('span', 'title');
		label.append(el('span', 'count', title), el('span', 'sub', sub));
		head.append(chev, label);
		const pending = files.filter(f => f.state === 'pending').map(f => f.absPath);
		if (withActions && pending.length > 0) {
			head.append(button('link', 'Undo All', 'Undo every change in these files', () => vscode.postMessage({ cmd: 'undoAll', paths: pending })));
			head.append(button('link', 'Keep All', 'Keep every change in these files', () => vscode.postMessage({ cmd: 'keepAll', paths: pending })));
			head.append(button('primary', 'Review', 'Go through these files one by one', () => vscode.postMessage({ cmd: 'review', paths: pending })));
		}
		const list = el('ul');
		files.forEach(f => list.append(row(f)));
		box.append(head, list);
		return box;
	}

	let last = { reply: [], earlier: [] };
	function render(model) {
		last = model;
		root.replaceChildren();
		const n = model.reply.length;
		if (n === 0 && model.earlier.length === 0) {
			root.append(el('div', 'empty', 'No changes from Claude to review. Files Claude changes in its next reply show up here.'));
			return;
		}
		if (n > 0) {
			const waiting = model.reply.filter(f => f.state === 'pending').length;
			root.append(card('reply', n + (n === 1 ? ' File' : ' Files'),
				waiting > 0 ? '· last reply' : '· last reply, all reviewed', model.reply, true));
		}
		if (model.earlier.length > 0) {
			root.append(card('earlier', 'Earlier · ' + model.earlier.length, '· still waiting', model.earlier, true));
		}
	}

	window.addEventListener('message', e => { if (e.data && e.data.type === 'model') render(e.data.model); });
	vscode.postMessage({ cmd: 'ready' });
</script>
</body>
</html>`;
}
