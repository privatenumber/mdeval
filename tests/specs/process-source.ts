import { describe, test, expect } from 'manten';
import { createFixture } from 'fs-fixture';
import spawn from 'nano-spawn';
import { processSource } from '../../src/process-source.ts';
import { parseMarkdown } from '../../src/parse-markdown.ts';

// Fixtures that import a relative module declare their module type. The suite also
// runs under tsx on older Node.js, which parses an ESM `.js` file without a package
// type as CommonJS, unlike Node.js itself (https://github.com/privatenumber/tsx/issues/867)
const esmPackageJson = JSON.stringify({ type: 'module' });

const processMarkdown = async (source: string) => {
	await using fixture = await createFixture({ 'test.md': source });
	const output = await processSource(parseMarkdown(source), fixture.getPath('test.md'));
	return output.source;
};

describe('processSource', () => {
	test('respects a stateful module resolve hook', async () => {
		const source = '<!--mdeval\nconst x = 0;\n-->\n<!--mdeval x-->old<!--/mdeval-->';
		const runner = `
			import { registerHooks } from 'node:module';
			import { fileURLToPath } from 'node:url';
			const { processSource } = await import(${JSON.stringify(new URL('../../src/process-source.ts', import.meta.url).href)});
			const { parseMarkdown } = await import(${JSON.stringify(new URL('../../src/parse-markdown.ts', import.meta.url).href)});
			const root = new URL('.', import.meta.url);
			const input = new URL('0.md', root);
			let index = 0;
			registerHooks({ resolve(specifier, context, next) {
				return next(specifier === input.href ? new URL(String(++index) + '.md', root).href : specifier, context);
			} });
			console.log((await processSource(parseMarkdown(${JSON.stringify(source)}), fileURLToPath(input))).source);
		`;
		await using fixture = await createFixture({
			'0.md': source,
			'1.md': source.replace('= 0', '= 1'),
			'2.md': source.replace('= 0', '= 2'),
			'run.mjs': runner,
		});
		const result = await spawn(process.execPath, ['--import', 'tsx', fixture.getPath('run.mjs')]);
		expect(result.stdout).toBe(source.replace('old', '1'));
	});

	test('evaluates the file on disk when it differs from the source', async () => {
		const source = '<!--mdeval\nconst x = 1;\n-->\n<!--mdeval x-->old<!--/mdeval-->';
		await using fixture = await createFixture({ 'test.md': source.replace('= 1', '= 22') });
		const output = await processSource(parseMarkdown(source), fixture.getPath('test.md'));
		expect(output.source).toBe(source.replace('old', '22'));
	});

	test('replaces marker with computed value', async () => {
		const source = '<!--mdeval\nconst x = 1 + 1;\n-->\n\nResult: <!--mdeval x-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', '2'));
	});

	test('returns the input document when markers are up to date', async () => {
		const source = '<!--mdeval\nconst x = 1 + 1;\n-->\n\nResult: <!--mdeval x-->2<!--/mdeval-->';
		await using fixture = await createFixture({ 'test.md': source });
		const document = parseMarkdown(source);
		expect(await processSource(document, fixture.getPath('test.md'))).toBe(document);
	});

	test('handles multiple script blocks', async () => {
		const source = '<!--mdeval\nconst a = 1;\n-->\n\n<!--mdeval\nconst b = 2;\n-->\n\n<!--mdeval a-->0<!--/mdeval--> <!--mdeval b-->0<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('a-->0', 'a-->1').replace('b-->0', 'b-->2'));
	});

	test('identifies the marker when a value is undefined', async () => {
		const source = '<!--mdeval\nconst obj = {}\n-->\n<!--mdeval 42-->old<!--/mdeval-->\n<!--mdeval obj.missing-->old<!--/mdeval-->';
		await expect(processMarkdown(source)).rejects.toThrow('Expression "obj.missing" evaluated to undefined');
	});

	test('identifies the marker when a value is null', async () => {
		const source = '<!--mdeval null-->old<!--/mdeval-->';
		await expect(processMarkdown(source)).rejects.toThrow('Expression "null" evaluated to null');
	});

	test('errors on duplicate variable names across blocks', async () => {
		await expect(processMarkdown(
			'<!--mdeval\nconst x = 1;\n-->\n\n<!--mdeval\nconst x = 2;\n-->\n\n<!--mdeval x-->0<!--/mdeval-->',
		)).rejects.toThrow();
	});

	test('errors on undefined marker expression', async () => {
		await expect(processMarkdown(
			'<!--mdeval\nconst x = 1;\n-->\n\n<!--mdeval y-->0<!--/mdeval-->',
		)).rejects.toThrow();
	});

	test('returns source unchanged for files with no mdeval content', async () => {
		const source = '# Just a normal markdown file\n\nHello world.';
		const output = await processMarkdown(source);
		expect(output).toBe(source);
	});

	test('returns source unchanged for script blocks with no markers', async () => {
		const source = '<!--mdeval\nconst x = 1;\n-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source);
	});

	test('evaluates self-contained expressions without script blocks', async () => {
		const source = 'Value: <!--mdeval (() => 42)()-->0<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('0', '42'));
	});

	test('script with syntax error produces meaningful error', async () => {
		await expect(processMarkdown(
			'<!--mdeval\nconst x = {;\n-->\n\n<!--mdeval x-->0<!--/mdeval-->',
		)).rejects.toThrow();
	});

	test('throws on reference error', async () => {
		await expect(processMarkdown(
			'<!--mdeval\nconst x = y + 1;\n-->\n\n<!--mdeval x-->0<!--/mdeval-->',
		)).rejects.toThrow();
	});

	test('throws on async rejection', async () => {
		await expect(processMarkdown(
			'<!--mdeval\nconst x = await Promise.reject(new Error("async fail"));\n-->\n\n<!--mdeval x-->0<!--/mdeval-->',
		)).rejects.toThrow('async fail');
	});

	test('user-declared `block` shadows the global helper', async () => {
		const source = '<!--mdeval\nconst block = (x) => `<<${x}>>`;\nconst value = "test";\n-->\n\n<!--mdeval block(value)-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', '<<test>>'));
	});

	test('user-declared `$` shadows the global helper', async () => {
		const source = '<!--mdeval\nconst $ = "jQuery";\n-->\n\n<!--mdeval $-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', 'jQuery'));
	});

	test('user-imported `block` from another module shadows the global helper', async () => {
		const helperJs = 'export const block = (x) => `IMPORTED:${x}`;';
		const md = '<!--mdeval\nimport { block } from \'./helpers.js\';\nconst value = "test";\n-->\n\n<!--mdeval block(value)-->old<!--/mdeval-->';
		await using fixture = await createFixture({
			'package.json': esmPackageJson,
			'helpers.js': helperJs,
			'test.md': md,
		});
		const output = await processSource(parseMarkdown(md), fixture.getPath('test.md'));
		expect(output.source).toBe(md.replace('old', 'IMPORTED:test'));
	});

	test('user-imported `$` from another module shadows the global helper', async () => {
		const helperJs = 'export const $ = "jQuery-from-helper";';
		const md = '<!--mdeval\nimport { $ } from \'./helpers.js\';\n-->\n\n<!--mdeval $-->old<!--/mdeval-->';
		await using fixture = await createFixture({
			'package.json': esmPackageJson,
			'helpers.js': helperJs,
			'test.md': md,
		});
		const output = await processSource(parseMarkdown(md), fixture.getPath('test.md'));
		expect(output.source).toBe(md.replace('old', 'jQuery-from-helper'));
	});

	test('block() wraps value with newlines', async () => {
		const source = '<!--mdeval\nconst x = "# Title";\n-->\n\n<!--mdeval block(x)-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', '\n# Title\n'));
	});

	test('block() uses CRLF in a CRLF document', async () => {
		const source = '# Test\r\n\r\n<!--mdeval block("hello")-->old<!--/mdeval-->\r\n';
		const output = await processMarkdown(source);
		expect(output).toBe('# Test\r\n\r\n<!--mdeval block("hello")-->\r\nhello\r\n<!--/mdeval-->\r\n');
		expect(await processMarkdown(output)).toBe(output);
	});

	test('normalizes generated LF and bare CR in a CRLF document', async () => {
		const source = '# Test\r\n\r\n<!--mdeval "a\\nb\\rc\\r\\nd"-->old<!--/mdeval-->\r\n';
		const output = await processMarkdown(source);
		expect(output).toBe('# Test\r\n\r\n<!--mdeval "a\\nb\\rc\\r\\nd"-->a\r\nb\r\nc\r\nd<!--/mdeval-->\r\n');
		expect(await processMarkdown(output)).toBe(output);
	});

	test('normalizes generated CRLF in an LF document', async () => {
		const source = '# Test\n\n<!--mdeval "a\\r\\nb"-->old<!--/mdeval-->\n';
		const output = await processMarkdown(source);
		expect(output).toBe('# Test\n\n<!--mdeval "a\\r\\nb"-->a\nb<!--/mdeval-->\n');
		expect(await processMarkdown(output)).toBe(output);
	});

	test('ignores stale value line endings when choosing the document style', async () => {
		const source = '# A\n# B\n<!--mdeval block("x")-->\r\nold\r\nline\r\nmore\r\n<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe('# A\n# B\n<!--mdeval block("x")-->\nx\n<!--/mdeval-->');
		expect(await processMarkdown(output)).toBe(output);
	});

	test('keeps consecutive CR and CRLF as two line breaks', async () => {
		const source = '# Test\n<!--mdeval block("a\\r\\r\\nb")-->old<!--/mdeval-->\n';
		const output = await processMarkdown(source);
		expect(output).toBe('# Test\n<!--mdeval block("a\\r\\r\\nb")-->\na\n\nb\n<!--/mdeval-->\n');
		expect(await processMarkdown(output)).toBe(output);
	});

	test('uses CR in a CR-only document', async () => {
		const source = '# Test\r\r<!--mdeval block("hello")-->old<!--/mdeval-->\r';
		const output = await processMarkdown(source);
		expect(output).toBe('# Test\r\r<!--mdeval block("hello")-->\rhello\r<!--/mdeval-->\r');
		expect(await processMarkdown(output)).toBe(output);
	});

	test('uses the majority line ending and leaves other source unchanged', async () => {
		const source = '<!--mdeval block("hello")-->old\nvalue<!--/mdeval-->\r\n\r\n# Test\r\n';
		const expected = '<!--mdeval block("hello")-->\r\nhello\r\n<!--/mdeval-->\r\n\r\n# Test\r\n';
		const output = await processMarkdown(source);
		expect(output).toBe(expected);
		expect(await processMarkdown(output)).toBe(expected);
	});

	test('uses LF for tied line endings or no line endings', async () => {
		const marker = '<!--mdeval block("hello")-->old<!--/mdeval-->';
		for (const source of [marker, `# Test\n${marker}\r\n`, `# Test\rX\r\n${marker}\n`]) {
			const output = await processMarkdown(source);
			expect(output).toBe(source.replace('old', '\nhello\n'));
			expect(await processMarkdown(output)).toBe(output);
		}
	});

	test('prefers CRLF over CR when they tie without LF', async () => {
		const source = '# A\r# B\r\n<!--mdeval block("x")-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe('# A\r# B\r\n<!--mdeval block("x")-->\r\nx\r\n<!--/mdeval-->');
		expect(await processMarkdown(output)).toBe(output);
	});

	test('coerces object to JSON', async () => {
		const source = '<!--mdeval\nconst x = { a: 1, b: 2 };\n-->\n\n<!--mdeval x-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', '{"a":1,"b":2}'));
	});

	test('coerces number to string', async () => {
		const source = '<!--mdeval\nconst x = 3.14;\n-->\n\n<!--mdeval x-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', '3.14'));
	});

	test('writes HTML-like values literally', async () => {
		const source = '<!--mdeval\nconst x = "<strong>bold</strong>";\n-->\n\n<!--mdeval x-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('x-->old<!--', 'x--><strong>bold</strong><!--'));
	});

	test('writes markdown-significant chars literally', async () => {
		const source = '<!--mdeval\nconst x = "**bold** [link](url)";\n-->\n\n<!--mdeval x-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('x-->old<!--', 'x-->**bold** [link](url)<!--'));
	});

	test('resolves unique expressions after duplicates', async () => {
		const source = '<!--mdeval\nconst x = "a";\nconst y = "b";\n-->\n\n<!--mdeval x-->?<!--/mdeval--> <!--mdeval x-->?<!--/mdeval--> <!--mdeval y-->?<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replaceAll('x-->?', 'x-->a').replace('y-->?', 'y-->b'));
	});

	test('replaces all markers referencing same variable', async () => {
		const source = '<!--mdeval\nconst x = 42;\n-->\n\nFirst: <!--mdeval x-->old<!--/mdeval--> Second: <!--mdeval x-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		const matches = [...output.matchAll(/<!--mdeval x-->42<!--\/mdeval-->/g)];
		expect(matches).toHaveLength(2);
	});

	test('evaluates duplicate expressions only once', async () => {
		const expr = '(() => { counter += 1; return counter; })()';
		const source = `<!--mdeval\nlet counter = 0;\n-->\n\nFirst: <!--mdeval ${expr}-->old<!--/mdeval--> Second: <!--mdeval ${expr}-->old<!--/mdeval-->`;
		const output = await processMarkdown(source);
		expect(output).toBe(source.replaceAll('old', '1'));
	});

	test('sets import.meta to the source file path', async () => {
		const md = '<!--mdeval\nconst filename = import.meta.filename;\n-->\n\n<!--mdeval filename-->?<!--/mdeval-->';
		await using fixture = await createFixture({ 'test.md': md });
		const resolvedPath = fixture.getPath('test.md');
		const output = await processSource(
			parseMarkdown(await fixture.readFile('test.md', 'utf8')),
			resolvedPath,
		);
		expect(output.source).toContain(resolvedPath);
	});

	test('runs TypeScript syntax', async () => {
		const source = [
			'<!--mdeval',
			'type User = { name: string };',
			'const user = { name: "a" } as User;',
			'const greet = (u: User): string => `hi ${u.name}`;',
			'-->',
			'',
			'<!--mdeval greet(user satisfies User)-->old<!--/mdeval-->',
		].join('\n');
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', 'hi a'));
	});

	test('imports relative .ts files', async () => {
		const md = '<!--mdeval\nimport { value } from \'./helper.ts\';\nconst x = value;\n-->\n\n<!--mdeval x-->?<!--/mdeval-->';
		await using fixture = await createFixture({
			'package.json': esmPackageJson,
			'helper.ts': 'export const value = 42;',
			'test.md': md,
		});
		const output = await processSource(
			parseMarkdown(await fixture.readFile('test.md', 'utf8')),
			fixture.getPath('test.md'),
		);
		expect(output.source).toBe(md.replace('?', '42'));
	});

	test('imports relative .js files', async () => {
		const md = '<!--mdeval\nimport { value } from \'./helper.js\';\nconst x = value;\n-->\n\n<!--mdeval x-->?<!--/mdeval-->';
		await using fixture = await createFixture({
			'package.json': esmPackageJson,
			'helper.js': 'export const value = "hello";',
			'test.md': md,
		});
		const output = await processSource(
			parseMarkdown(await fixture.readFile('test.md', 'utf8')),
			fixture.getPath('test.md'),
		);
		expect(output.source).toBe(md.replace('?', 'hello'));
	});

	test('importing .md file without mdeval content resolves to empty namespace', async () => {
		const plainMd = '# Just markdown\n\nHello.';
		const consumerMd = '<!--mdeval\nimport * as plain from \'./plain.md\';\nconst label = plain.person ?? \'fallback\';\n-->\n\n<!--mdeval label-->old<!--/mdeval-->';
		await using fixture = await createFixture({
			'plain.md': plainMd,
			'consumer.md': consumerMd,
		});
		const output = await processSource(
			parseMarkdown(await fixture.readFile('consumer.md', 'utf8')),
			fixture.getPath('consumer.md'),
		);
		expect(output.source).toBe(consumerMd.replace('old', 'fallback'));
	});

	test('named imports against .md without exports surface a clear linker error', async () => {
		const plainMd = '# Just markdown\n\nHello.';
		const consumerMd = '<!--mdeval\nimport { person } from \'./plain.md\';\nconst x = person;\n-->\n\n<!--mdeval x-->old<!--/mdeval-->';
		await using fixture = await createFixture({
			'plain.md': plainMd,
			'consumer.md': consumerMd,
		});
		await expect(
			processSource(
				parseMarkdown(await fixture.readFile('consumer.md', 'utf8')),
				fixture.getPath('consumer.md'),
			),
		).rejects.toThrow(/does not provide an export named ['"]person['"]/);
	});

	test('imports from other .md files', async () => {
		const dataMd = '<!--mdeval\nexport const version = "1.0.0";\nexport const name = "test";\n-->\n\nVersion: <!--mdeval version-->?<!--/mdeval-->';
		const consumerMd = '<!--mdeval\nimport { version, name } from \'./data.md\';\nconst label = name + "@" + version;\n-->\n\n<!--mdeval label-->?<!--/mdeval-->';
		await using fixture = await createFixture({
			'data.md': dataMd,
			'consumer.md': consumerMd,
		});
		const output = await processSource(
			parseMarkdown(await fixture.readFile('consumer.md', 'utf8')),
			fixture.getPath('consumer.md'),
		);
		expect(output.source).toBe(consumerMd.replace('?', 'test@1.0.0'));
	});

	test('imported .md ignores script blocks inside code fences', async () => {
		const dataMd = [
			'# Data',
			'',
			'````markdown',
			'<!--mdeval',
			'export const version = "wrong";',
			'-->',
			'````',
			'',
			'<!--mdeval',
			'export const version = "right";',
			'-->',
		].join('\n');
		const consumerMd = '<!--mdeval\nimport { version } from \'./data.md\';\nconst x = version;\n-->\n\n<!--mdeval x-->?<!--/mdeval-->';
		await using fixture = await createFixture({
			'data.md': dataMd,
			'consumer.md': consumerMd,
		});
		const output = await processSource(
			parseMarkdown(await fixture.readFile('consumer.md', 'utf8')),
			fixture.getPath('consumer.md'),
		);
		expect(output.source).toBe(consumerMd.replace('?', 'right'));
	});

	test('evaluates expression markers', async () => {
		const source = '<!--mdeval\nconst data = { name: "hello", count: 42 };\n-->\n\n<!--mdeval data.name-->?<!--/mdeval--> <!--mdeval data.count-->?<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(
			source.replace('data.name-->?', 'data.name-->hello').replace('data.count-->?', 'data.count-->42'),
		);
	});

	test('evaluates inline computation expressions', async () => {
		const source = '<!--mdeval\nconst items = [1, 2, 3];\n-->\n\n<!--mdeval items.length + " items"-->?<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('?', '3 items'));
	});

	test('evaluates multi-line IIFE expressions', async () => {
		const source = '<!--mdeval\nconst items = [1, 2, 3];\n-->\n\n<!--mdeval (() => {\n  const count = items.length;\n  return count + " items";\n})()-->?<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('?', '3 items'));
	});

	test('evaluates IIFE expressions', async () => {
		const source = '<!--mdeval\n-->\n\n<!--mdeval (() => 1 + 1)()-->?<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('?', '2'));
	});

	test('is idempotent — running twice produces identical output', async () => {
		const source = '<!--mdeval\nconst x = 1 + 1;\nconst y = "hello";\n-->\n\n<!--mdeval x-->old<!--/mdeval--> <!--mdeval y-->old<!--/mdeval-->';
		const first = await processMarkdown(source);
		const second = await processMarkdown(first);
		expect(second).toBe(first);
	});

	test('errors when value contains closing sentinel', async () => {
		await expect(processMarkdown([
			'<!--mdeval',
			'const x = String.fromCharCode(60) + "!--/mdeval" + String.fromCharCode(45,45,62);',
			'-->',
			'',
			'<!--mdeval x-->old<!--/mdeval-->',
		].join('\n'))).rejects.toThrow();
	});

	test('errors when value contains opening sentinel', async () => {
		await expect(processMarkdown([
			'<!--mdeval',
			'const x = String.fromCharCode(60) + "!--mdeval y" + String.fromCharCode(45,45,62);',
			'-->',
			'',
			'<!--mdeval x-->old<!--/mdeval-->',
		].join('\n'))).rejects.toThrow();
	});

	test('errors when a value contains a CRLF script opening', async () => {
		const source = '<!--mdeval\nconst x = "<" + "!--mdeval\\r\\nabc";\n-->\n<!--mdeval x-->old<!--/mdeval-->';
		await expect(processMarkdown(source)).rejects.toThrow('Expression "x" produced a value containing mdeval comment syntax');
	});

	test('errors when a value turns its closing tag into fence info', async () => {
		// The value's closing fence and `<!--/mdeval-->` share a line, which
		// GitHub renders as a new fence whose info string is the closing tag
		const source = '<!--mdeval\nconst x = "```text\\na\\n```";\n-->\n\n<!--mdeval x-->old<!--/mdeval-->\n';
		await expect(processMarkdown(source)).rejects.toThrow('Expression "x" produced a value that changes which mdeval comments GitHub renders, so the next run would not find the same markers. Wrap block-level Markdown, such as a code block, in block().');
	});

	test('blames the value that hides a later marker', async () => {
		// The unclosed fence in `x` turns the rest of the document into code
		const source = '<!--mdeval\nconst x = "\\n```text\\na\\n";\n-->\n\n<!--mdeval x-->old<!--/mdeval-->\n\n<!--mdeval 1-->old<!--/mdeval-->\n';
		await expect(processMarkdown(source)).rejects.toThrow(/^Expression "x" produced a value that changes which mdeval comments GitHub renders, so the next run would not find the same markers\.$/);
	});

	test('allows a block-level value on its own lines', async () => {
		const source = '<!--mdeval\nconst x = "\\n```text\\na\\n```\\n";\n-->\n\n<!--mdeval x-->old<!--/mdeval-->\n';
		expect(await processMarkdown(source)).toBe(source.replace('old', '\n```text\na\n```\n'));
	});

	test('allows a bare carriage return after the mdeval tag', async () => {
		// In a paragraph, the value's comment can span the CR and still close before
		// the closing tag. A marker that starts its line would be an HTML block line,
		// whose comment would swallow the closing tag on GitHub.
		const source = '# Test\r\rText <!--mdeval "<" + "!--mdeval\\rabc" + String.fromCharCode(45, 45, 62)-->old<!--/mdeval-->';
		expect(await processMarkdown(source)).toBe(source.replace('old', '<!--mdeval\rabc-->'));
	});

	test('allows values containing non-matching mdeval substrings', async () => {
		const source = [
			'<!--mdeval',
			'const x = "<" + "!--mdevaluation" + String.fromCharCode(45,45,62);',
			'-->',
			'',
			'<!--mdeval x-->old<!--/mdeval-->',
		].join('\n');
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', '<!--mdevaluation-->'));
	});

	test('preserves markers inside code fences', async () => {
		const source = [
			'<!--mdeval',
			'const x = "hello";',
			'-->',
			'',
			'```',
			'<!--mdeval x-->example<!--/mdeval-->',
			'```',
			'',
			'Value: <!--mdeval x-->old<!--/mdeval-->',
		].join('\n');
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', 'hello'));
	});

	test('preserves markers inside indented code blocks', async () => {
		const source = [
			'<!--mdeval',
			'const x = "hello";',
			'-->',
			'',
			'    some code',
			'    <!--mdeval x-->keep<!--/mdeval-->',
			'',
			'Value: <!--mdeval x-->old<!--/mdeval-->',
		].join('\n');
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', 'hello'));
	});

	test('$ runs shell command and interpolates stdout', async () => {
		const source = '<!--mdeval $`echo hello`-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', 'hello'));
	});

	test('$ works with script variable', async () => {
		const source = '<!--mdeval\nconst result = $`echo world`;\n-->\n\n<!--mdeval result-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', 'world'));
	});

	test('$ with multiline output', async () => {
		const source = '<!--mdeval $`printf "a\\nb\\nc"`-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', 'a\nb\nc'));
	});

	test('resolves promise expressions', async () => {
		const source = '<!--mdeval\n-->\n\n<!--mdeval Promise.resolve("async value")-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', 'async value'));
	});

	test('resolves promise from script variable', async () => {
		const source = '<!--mdeval\nconst x = Promise.resolve(42);\n-->\n\n<!--mdeval x-->old<!--/mdeval-->';
		const output = await processMarkdown(source);
		expect(output).toBe(source.replace('old', '42'));
	});

	test('updates marker immediately after inline code', async () => {
		const source = [
			'<!--mdeval',
			'const x = "hello";',
			'-->',
			'',
			'`code`<!--mdeval x-->old<!--/mdeval-->',
		].join('\n');
		const output = await processMarkdown(source);
		expect(output).not.toBe(source);
		expect(output).toBe(source.replace('old', 'hello'));
	});
});
