import { fork } from 'node:child_process';
import { once } from 'node:events';
import { resolveFiles } from './resolve-files.ts';
import type { evaluateFile } from './evaluate-file.ts';
import type { RenderedLeak } from './find-rendered-leaks.ts';

export { resolveFiles };
export {
	parseMarkdown as parse, MarkdownParseError, type ParseResult, type Marker, type ScriptBlock,
} from './parse-markdown.ts';
export { compile } from './compile.ts';
export { findRenderedLeaks, type RenderedLeak } from './find-rendered-leaks.ts';

export type Evaluation = Awaited<ReturnType<typeof evaluateFile>> & {
	leaks: RenderedLeak[];
};

export type EvaluationFailure = {
	path: string;
	location: string;
	message: string;
};

export const evaluate = async (
	patterns: readonly string[],
	{ cwd = process.cwd() } = {},
): Promise<Evaluation[]> => {
	const { files, errors } = await resolveFiles(patterns, { cwd });
	if (errors.length > 0) {
		throw new AggregateError(errors.map(message => new Error(message)), errors.join('\n'));
	}
	if (files.length === 0) {
		return [];
	}

	// One module cache per batch. Script output stays separate from the result channel.
	const child = fork(new URL(import.meta.resolve('#evaluate-worker')), {
		cwd,
		execArgv: [],
		serialization: 'advanced',
	});
	let results: (Evaluation | EvaluationFailure)[] | undefined;
	child.on('message', (message: { mdevalResults?: (Evaluation | EvaluationFailure)[] } | null) => {
		if (Array.isArray(message?.mdevalResults)) {
			results = message.mdevalResults;
		}
	});
	// A failed spawn has no IPC reader. Sending early would emit a second error.
	child.once('spawn', () => child.send(files));
	const [code, signal] = await once(child, 'close');
	if (!results || code !== 0) {
		throw new Error(`Evaluation did not complete (exit ${signal ?? code})`);
	}
	const failures = results.filter(result => 'message' in result);
	if (failures.length > 0) {
		throw new AggregateError(failures, failures.map(error => `${error.location}: ${error.message}`).join('\n'));
	}
	return results.filter(result => 'output' in result);
};
