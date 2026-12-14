import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createFixture } from 'fs-fixture';
import { describe, test } from 'manten';
import {
	compile, evaluate, findRenderedLeaks, parse, resolveFiles,
} from 'mdeval/api';

describe('mdeval/api', () => {
	test('inspects and compiles unsaved Markdown without running the script', () => {
		const source = '<!--mdeval\nthrow new Error("not run");\n-->\n\n<!--mdeval 42-->0<!--/mdeval-->';
		const parsed = parse(source);
		assert.equal(parsed.markers[0].expression, '42');
		assert.match(compile(source, 'note.md', parsed), /throw new Error\("not run"\)/);
		assert.deepEqual(findRenderedLeaks(source), []);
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
		assert.deepEqual(await resolveFiles(patterns, { cwd }), {
			files: ['result.md'],
			errors: [],
		});
		for (const n of [1, 2]) {
			await fs.writeFile(path.join(cwd, 'data.md'), data(n));
			assert.deepEqual(await evaluate(patterns, { cwd }), [{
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

	test('reports file errors and rejects incomplete batches even on exit zero', async () => {
		await using fixture = await createFixture({
			'broken.md': '<!--mdeval missing-->0<!--/mdeval-->',
			'thrown.md': '<!--mdeval\nthrow Object.create(null);\n-->\n\n<!--mdeval 1-->1<!--/mdeval-->',
			'exit.md': '<!--mdeval process.exit(0)-->0<!--/mdeval-->',
		});
		const cwd = fixture.path;
		await assert.rejects(evaluate([''], { cwd }), /nonempty/);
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
