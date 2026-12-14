import fs from 'node:fs/promises';
import path from 'node:path';
import { parseMarkdown } from './parse-markdown.ts';
import { processSource } from './process-source.ts';
import type { RenderedLeak } from './find-rendered-leaks.ts';

export type Evaluation = {
	path: string;
	onlyMdeval: boolean;
	leaks: readonly RenderedLeak[];
} & (
	| { changed: false }
	| {
		changed: true;
		source: string;
		output: string;
	}
);

// Shared by the standalone CLI and the API's fresh process, never the API caller.
export const evaluateFile = async (file: string, { check = false } = {}): Promise<Evaluation> => {
	const resolvedPath = path.resolve(file);
	if (path.extname(resolvedPath) !== '.md') {
		throw new Error('mdeval only processes .md files');
	}
	// The loader strictly decodes active files before executing them.
	const input = parseMarkdown(await fs.readFile(resolvedPath, 'utf8'));
	const output = await processSource(input, resolvedPath);
	const shared = {
		path: file,
		onlyMdeval: input.onlyMdeval,
		leaks: (check ? input : output).leaks,
	};
	return input === output
		? {
			...shared,
			changed: false,
		}
		: {
			...shared,
			changed: true,
			source: input.source,
			output: output.source,
		};
};
