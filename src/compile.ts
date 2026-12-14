import { generateModule } from './generate-module.ts';
import { createSourceBuilder } from './source-builder.ts';
import type { ParseResult } from './parse-markdown.ts';

export const compile = (source: string, filePath: string, parsed?: ParseResult): string => {
	const out = createSourceBuilder(filePath, source);
	for (const { text, sourceOffset } of generateModule(source, parsed)) {
		if (sourceOffset === undefined) {
			out.appendSynthetic(text);
		} else {
			out.appendSource(text, sourceOffset);
		}
	}
	return out.toModuleSource();
};
