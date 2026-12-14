import fs from 'node:fs/promises';
import path from 'node:path';
import { parseMarkdown, isOnlyMdeval } from './parse-markdown.ts';
import { processSource } from './process-source.ts';

// Shared by the standalone CLI and the API's fresh process, never the API caller.
export const evaluateFile = async (file: string) => {
	if (path.extname(file) !== '.md') {
		throw new Error('mdeval only processes .md files');
	}
	const resolvedPath = path.resolve(file);
	// The loader strictly decodes active files before executing them.
	const source = await fs.readFile(resolvedPath, 'utf8');
	const parsed = parseMarkdown(source);
	const output = await processSource(source, resolvedPath, parsed);
	return {
		path: file,
		source,
		output,
		changed: output !== source,
		onlyMdeval: isOnlyMdeval(source, parsed),
	};
};
