import { getExpressionPlan, type MarkdownDocument } from './parse-markdown.ts';
import { MARKER_OPEN } from './comment-syntax.ts';

export const EXPORT_PREFIX = '__mdeval_';

type SourceChunk = {
	text: string;
	sourceOffset?: number;
};

// Both execution and type checking use the same evaluate-once module.
export const generateModule = (document: MarkdownDocument): SourceChunk[] => {
	const { scriptBlocks, markers } = document;
	const chunks: SourceChunk[] = [];
	for (const block of scriptBlocks) {
		chunks.push({
			text: block.content,
			sourceOffset: block.contentStart,
		});
		if (!block.content.endsWith('\n')) {
			chunks.push({ text: '\n' });
		}
	}

	if (markers.length === 0) {
		return chunks;
	}

	const variables: string[] = [];
	chunks.push({ text: `const ${EXPORT_PREFIX}run = async () => {\n` });
	for (const [expression, { index, start }] of getExpressionPlan(document)) {
		const variable = `${EXPORT_PREFIX}${index}`;
		// The leading operand makes V8 report the expression instead of the synthetic declaration.
		chunks.push(
			{ text: `const ${variable} = ${EXPORT_PREFIX}guard((void 0,\n` },
			{
				text: expression,
				sourceOffset: start + MARKER_OPEN.length,
			},
			{ text: '\n));\n' },
		);
		variables.push(variable);
	}
	chunks.push({ text: `return [${variables.join(', ')}];\n};\nlet ${EXPORT_PREFIX}get = ${EXPORT_PREFIX}run;\nexport const ${EXPORT_PREFIX}markers = () => {\nconst ${EXPORT_PREFIX}promise = ${EXPORT_PREFIX}get();\n${EXPORT_PREFIX}get = () => ${EXPORT_PREFIX}promise;\nreturn ${EXPORT_PREFIX}promise;\n};\n` });
	return chunks;
};
