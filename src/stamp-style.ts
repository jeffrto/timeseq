import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, ViewPlugin } from '@codemirror/view';
import type { DecorationSet, EditorView, ViewUpdate } from '@codemirror/view';
import { stampRange } from './logic';

const mark = Decoration.mark({ class: 'timeseq-stamp' });

export function stampHighlighter(isStamp: (s: string) => boolean) {
	const build = (view: EditorView): DecorationSet => {
		const b = new RangeSetBuilder<Decoration>();
		for (const { from, to } of view.visibleRanges) {
			for (let pos = from; pos <= to; ) {
				const line = view.state.doc.lineAt(pos);
				const r = stampRange(line.text, isStamp);
				if (r) b.add(line.from + r.from, line.from + r.to, mark);
				pos = line.to + 1;
			}
		}
		return b.finish();
	};
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;
			constructor(view: EditorView) {
				this.decorations = build(view);
			}
			update(u: ViewUpdate) {
				if (u.docChanged || u.viewportChanged) this.decorations = build(u.view);
			}
		},
		{ decorations: (v) => v.decorations },
	);
}

// Reading view: "<li>[bullet/collapse/checkbox] <strong>time</strong>: ..."
const LEADING = ['list-bullet', 'list-collapse-indicator', 'task-list-item-checkbox'];

function isLeading(node: Node): boolean {
	if (node.nodeType === Node.TEXT_NODE) return !node.textContent?.trim();
	return node instanceof HTMLElement && LEADING.some((c) => node.classList.contains(c));
}

export function markRenderedStamps(el: HTMLElement, isStamp: (s: string) => boolean) {
	el.querySelectorAll('li > strong').forEach((strong) => {
		for (let prev = strong.previousSibling; prev; prev = prev.previousSibling) {
			if (!isLeading(prev)) return;
		}
		if (strong.nextSibling?.textContent?.startsWith(':') && isStamp(strong.textContent ?? '')) {
			strong.addClass('timeseq-stamp');
		}
	});
}
