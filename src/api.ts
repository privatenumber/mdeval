import { fork } from 'node:child_process';
import { once } from 'node:events';
import { uniqueFiles } from './resolve-files.ts';
import type { Evaluation } from './evaluate-file.ts';

export { resolveFiles } from './resolve-files.ts';
export {
	parseMarkdown as parse, MarkdownParseError, type MarkdownDocument, type Marker, type ScriptBlock,
} from './parse-markdown.ts';
export { compile } from './compile.ts';
export type { RenderedLeak } from './find-rendered-leaks.ts';
export type { Evaluation } from './evaluate-file.ts';

export type EvaluationFailure = {
	path: string;
	location: string;
	message: string;
};

export const evaluate = async (
	files: readonly string[],
	{ cwd = process.cwd() } = {},
): Promise<Evaluation[]> => {
	if (files.length === 0) {
		return [];
	}
	const inputs = uniqueFiles(files, cwd);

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
	child.once('spawn', () => child.send(inputs));
	const [code, signal] = await once(child, 'close');
	if (!results || code !== 0) {
		throw new Error(`Evaluation did not complete (exit ${signal ?? code})`);
	}
	const failures = results.filter(result => 'message' in result);
	if (failures.length > 0) {
		throw new AggregateError(failures, failures.map(error => `${error.location}: ${error.message}`).join('\n'));
	}
	return results.filter(result => 'changed' in result);
};
