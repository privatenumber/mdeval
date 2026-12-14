import { generateModule } from './generate-module.ts';
import { createSourceBuilder } from './source-builder.ts';
import type { MarkdownDocument } from './parse-markdown.ts';

export const compile = (document: MarkdownDocument, filePath: string): string => {
	const out = createSourceBuilder(filePath, document.source);
	for (const { text, sourceOffset } of generateModule(document)) {
		if (sourceOffset === undefined) {
			out.appendSynthetic(text);
		} else {
			out.appendSource(text, sourceOffset);
		}
	}
	return out.toModuleSource();
};
