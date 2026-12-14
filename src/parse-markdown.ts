import { findComments, type Comment } from 'gfm-comments';
import {
	COMMENT_TAG, MARKER_CLOSE, COMMENT_CLOSE, isOpeningAt,
} from './comment-syntax.ts';
import { findRenderedLeaks, type RenderedLeak } from './find-rendered-leaks.ts';

export type Marker = Readonly<{
	expression: string;
	start: number;
	end: number;
}>;

export class MarkdownParseError extends Error {
	readonly offset: number;

	constructor(message: string, offset: number) {
		super(message);
		this.offset = offset;
	}
}

export type ScriptBlock = Readonly<{
	content: string;
	contentStart: number;
	start: number;
	end: number;
}>;

type ExpressionPlan = Map<string, {
	index: number;
	start: number;
}>;
const expressionPlans = new WeakMap<MarkdownDocument, ExpressionPlan>();

export type MarkdownDocument = Readonly<{
	source: string;
	scriptBlocks: readonly ScriptBlock[];
	markers: readonly Marker[];
	onlyMdeval: boolean;
	leaks: readonly RenderedLeak[];
}>;

export const getExpressionPlan = (document: MarkdownDocument): ExpressionPlan => {
	const existing = expressionPlans.get(document);
	if (existing) {
		return existing;
	}
	const plan: ExpressionPlan = new Map();
	for (const { expression, start } of document.markers) {
		if (!plan.has(expression)) {
			plan.set(expression, {
				index: plan.size,
				start,
			});
		}
	}
	expressionPlans.set(document, plan);
	return plan;
};

const findNextMdevalOpening = (source: string, from: number): number => {
	let cursor = from;
	while (cursor < source.length) {
		const candidate = source.indexOf(COMMENT_TAG, cursor);
		if (candidate === -1 || isOpeningAt(source, candidate)) {
			return candidate;
		}
		cursor = candidate + COMMENT_TAG.length;
	}
	return -1;
};

const unclosedScriptMessage = (start: number, detail: string) => `mdeval: unclosed script block at offset ${start} (${detail})`;
const unclosedMarkerMessage = (start: number, detail: string) => `mdeval: unclosed marker open at offset ${start} (${detail})`;

// Returns the index of the first rendered comment that is an mdeval opening or
// a `<!--/mdeval-->`, or `comments.length` when there is none.
const findMarkerBoundary = (source: string, comments: Comment[], from: number): number => {
	for (let index = from; index < comments.length; index += 1) {
		const { start, end } = comments[index];
		if (
			isOpeningAt(source, start)
			|| (end - start === MARKER_CLOSE.length && source.startsWith(MARKER_CLOSE, start))
		) {
			return index;
		}
	}
	return comments.length;
};

// Script blocks (`<!--mdeval\n…-->`) and value markers
// (`<!--mdeval expr-->value<!--/mdeval-->`) are found among the comments that
// GitHub renders, so literal syntax examples in code are not active markers.
export const parseMarkdown = (source: string): MarkdownDocument => {
	const comments = source.includes(COMMENT_TAG) ? findComments(source) : undefined;
	const scriptBlocks: ScriptBlock[] = [];
	const markers: Marker[] = [];

	for (let index = 0; comments && index < comments.length; index += 1) {
		const { start, end, contentEnd } = comments[index];
		if (!isOpeningAt(source, start)) {
			continue;
		}
		const afterTag = start + COMMENT_TAG.length;
		const nextChar = source[afterTag];

		// A comment that GitHub never closes hides the rest of the page or footnote.
		// Openings that GitHub shows as text, such as examples in code, are not
		// comments, so they are not reported.
		if (contentEnd === end) {
			throw new MarkdownParseError(
				nextChar === ' '
					? unclosedMarkerMessage(start, 'missing `-->` on the marker open')
					: unclosedScriptMessage(start, 'missing `-->`'),
				start,
			);
		}

		// `--!>` also closes a comment on GitHub, but only `-->` closes an opening
		if (!source.startsWith(COMMENT_CLOSE, contentEnd)) {
			continue;
		}

		// Script block: <!--mdeval followed by LF or CRLF. We accept CRLF so
		// files saved on Windows (or via git autocrlf) still parse.
		if (nextChar !== ' ') {
			const contentStart = nextChar === '\n' ? afterTag + 1 : afterTag + 2;
			const nextOpening = findNextMdevalOpening(source, contentStart);
			if (nextOpening !== -1 && nextOpening < contentEnd) {
				throw new MarkdownParseError(
					unclosedScriptMessage(start, 'another mdeval opening found before `-->`'),
					start,
				);
			}
			scriptBlocks.push({
				content: source.slice(contentStart, contentEnd),
				contentStart,
				start,
				end,
			});
			continue;
		}

		// Value marker: <!--mdeval followed by a space. Its value runs to the
		// next rendered closing comment, and comments in the value are skipped.
		const close = findMarkerBoundary(source, comments, index + 1);
		const closing = comments[close];
		if (!closing || isOpeningAt(source, closing.start)) {
			// A `<!--/mdeval-->` that GitHub shows as text or code does not close a
			// marker, such as one after a fence on the same line, which becomes the
			// fence's info string.
			const literal = source.indexOf(MARKER_CLOSE, end);
			throw new MarkdownParseError(
				unclosedMarkerMessage(
					start,
					literal !== -1 && literal < (closing?.start ?? source.length)
						? `\`<!--/mdeval-->\` at offset ${literal} does not render as a comment on GitHub`
						: 'missing `<!--/mdeval-->`',
				),
				start,
			);
		}
		markers.push({
			expression: source.slice(afterTag + 1, contentEnd),
			start,
			end: closing.end,
		});
		index = close;
	}

	let onlyMdeval: boolean | undefined;
	let leaks: RenderedLeak[] | undefined;
	return {
		source,
		scriptBlocks,
		markers,
		get onlyMdeval() {
			onlyMdeval ??= isOnlyMdeval(source, scriptBlocks, markers);
			return onlyMdeval;
		},
		get leaks() {
			leaks ??= findRenderedLeaks(source, comments);
			return leaks;
		},
	};
};

const isOnlyMdeval = (
	source: string,
	scriptBlocks: readonly ScriptBlock[],
	markers: readonly Marker[],
): boolean => {
	// Marker values render as page content, so only a file of script blocks renders nothing
	if (scriptBlocks.length === 0 || markers.length > 0) {
		return false;
	}

	let cursor = 0;
	for (const block of scriptBlocks) {
		if (source.slice(cursor, block.start).trim() !== '') {
			return false;
		}
		cursor = block.end;
	}
	return source.slice(cursor).trim() === '';
};
