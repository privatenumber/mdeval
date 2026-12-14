import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createFixture } from 'fs-fixture';
import { describe, test } from 'manten';
import {
	compile, evaluate, parse, resolveFiles,
} from 'mdeval/api';

describe('mdeval/api', () => {
	test('inspects and compiles unsaved Markdown without running the script', () => {
		const source = '<!--mdeval\nthrow new Error("not run");\n-->\n\n<!--mdeval 42-->0<!--/mdeval-->';
		const document = parse(source);
		assert.equal(document.source, source);
		assert.equal(document.markers[0].expression, '42');
		assert.equal(document.scriptBlocks.length, 1);
		assert.equal(document.onlyMdeval, false);
		assert.deepEqual(document.leaks, []);
		assert.match(compile(document, 'note.md'), /throw new Error\("not run"\)/);
		assert.match(compile(document, 'copy.md'), /throw new Error\("not run"\)/);
		assert.equal(parse('<!--mdeval\nthrow new Error("not run");\n-->').onlyMdeval, true);
		assert.deepEqual(parse('`<!--/mdeval-->`').leaks, [{
			delimiter: '<!--/mdeval-->',
			line: 1,
			column: 2,
		}]);
	});

	test('uses the batch cwd and fresh imports without rewriting files or changing caller globals', async () => {
		const source = '<!--mdeval\nimport { n } from "./data.md";\nglobalThis.fromNote = n;\nprocess.send([]);\n-->\n\nCount: <!--mdeval n-->0<!--/mdeval-->';
		const data = (n: number) => `<!--mdeval\nexport const n = ${n};\n-->`;
		await using fixture = await createFixture({
			'data.md': data(1),
			'result.md': source,
		});
		const cwd = fixture.path;
		const patterns = ['*.md', '!data.md', 'result.md'];
		const files = await resolveFiles(patterns, { cwd });
		assert.deepEqual(files, ['result.md']);
		for (const n of [1, 2]) {
			await fs.writeFile(path.join(cwd, 'data.md'), data(n));
			assert.deepEqual(await evaluate(files, { cwd }), [{
				path: 'result.md',
				source,
				output: source.replace('>0<', `>${n}<`),
				changed: true,
				onlyMdeval: false,
				leaks: [],
			}]);
		}
		assert.equal('fromNote' in globalThis, false);
		assert.equal(await fs.readFile(path.join(cwd, 'result.md'), 'utf8'), source);
	});

	test('takes literal paths, keeps the first spelling, and omits texts for current files', async () => {
		const leak = '`<!--mdeval x-->old<!--/mdeval-->`';
		const source = `<!--mdeval "a\\nb"-->old<!--/mdeval-->\n\n${leak}`;
		const output = source.replace('>old<', '>a\nb<');
		await using fixture = await createFixture({
			'[a].md': source,
			'a.md': `<!--mdeval 1-->1<!--/mdeval-->\n\n${leak}`,
		});
		const cwd = fixture.path;
		assert.deepEqual(await evaluate(['./[a].md', 'a.md', path.join(cwd, '[a].md')], { cwd }), [{
			path: './[a].md',
			changed: true,
			source,
			output,
			onlyMdeval: false,
			leaks: [{
				delimiter: '<!--mdeval',
				line: 4,
				column: 2,
			}],
		}, {
			path: 'a.md',
			changed: false,
			onlyMdeval: false,
			leaks: [{
				delimiter: '<!--mdeval',
				line: 3,
				column: 2,
			}],
		}]);
		await assert.rejects(evaluate(['*.md'], { cwd }), (error) => {
			assert.ok(error instanceof AggregateError);
			assert.equal(error.errors[0].path, '*.md');
			assert.match(error.errors[0].message, /ENOENT/);
			return true;
		});
		assert.deepEqual(await evaluate([], { cwd }), []);
		assert.deepEqual(await resolveFiles(['unmatched-*.md'], { cwd }), []);
	});

	test('reports file errors and rejects incomplete batches even on exit zero', async () => {
		await using fixture = await createFixture({
			'broken.md': '<!--mdeval missing-->0<!--/mdeval-->',
			'thrown.md': '<!--mdeval\nthrow Object.create(null);\n-->\n\n<!--mdeval 1-->1<!--/mdeval-->',
			'exit.md': '<!--mdeval process.exit(0)-->0<!--/mdeval-->',
		});
		const cwd = fixture.path;
		await assert.rejects(resolveFiles(['', 'missing.md'], { cwd }), (error) => {
			assert.ok(error instanceof AggregateError);
			assert.deepEqual(error.errors.map(failure => failure.message), [
				'Expected a nonempty path or pattern',
				'missing.md: file does not exist',
			]);
			return true;
		});
		await assert.rejects(evaluate(['broken.md', 'thrown.md'], { cwd }), (error) => {
			assert.ok(error instanceof AggregateError);
			assert.equal(error.errors[0].path, 'broken.md');
			assert.match(error.errors[0].message, /missing/);
			assert.equal(error.errors[1].path, 'thrown.md');
			assert.match(error.errors[1].message, /thrown value/);
			return true;
		});
		await assert.rejects(evaluate(['exit.md'], { cwd }), /did not complete/);
		await assert.rejects(evaluate([path.join(cwd, 'broken.md')], {
			cwd: path.join(cwd, 'missing'),
		}), { code: 'ENOENT' });
	});
});
