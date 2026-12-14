import type { LoadHookSync } from 'node:module';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compile } from './compile.ts';
import { parseMarkdown } from './parse-markdown.ts';
import { nodeModulesPattern } from './node-modules.ts';
import { handoffKey, parsedHandoffs } from './parsed-handoff.ts';

const utf8Decoder = new TextDecoder('utf-8', {
	fatal: true,
	ignoreBOM: true,
});

// For module.registerHooks(), which runs hooks synchronously in-thread
export const load: LoadHookSync = (url, context, nextLoad) => {
	const moduleUrl = new URL(url);
	if (moduleUrl.protocol !== 'file:' || !moduleUrl.pathname.endsWith('.md')) {
		return nextLoad(url, context);
	}

	const filePath = fileURLToPath(moduleUrl);
	const bytes = fs.readFileSync(filePath);
	let source: string;
	try {
		source = utf8Decoder.decode(bytes);
	} catch {
		throw new Error(`${filePath}: not valid UTF-8`);
	}
	// Standalone `mdeval/loader` imports never register a hand-off; skip the realpath.
	let document;
	if (parsedHandoffs.size > 0) {
		const key = handoffKey(url);
		const handoff = parsedHandoffs.get(key);
		parsedHandoffs.delete(key);
		if (handoff?.source === source) {
			document = handoff;
		}
	}
	return {
		// Node.js strips TypeScript types in place, so the source map stays valid.
		// It refuses to strip URLs with a node_modules segment, even plain JavaScript.
		// It checks the full URL, including query and fragment, for / or \ on both sides:
		// https://github.com/nodejs/node/blob/v24.14.1/lib/internal/util.js#L562-L565
		format: nodeModulesPattern.test(url) ? 'module' : 'module-typescript',
		source: compile(document ?? parseMarkdown(source), filePath),
		shortCircuit: true,
	};
};
