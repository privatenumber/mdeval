import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import {
	describe, expect, test,
} from 'manten';
import { createFixture } from 'fs-fixture';
import nanoSpawn from 'nano-spawn';

const cliPath = path.resolve(import.meta.dirname, '../../dist/cli.mjs');

const mdeval = (
	arguments_: string[],
	cwd?: string,
) => nanoSpawn(process.execPath, [cliPath, ...arguments_], cwd ? { cwd } : undefined);

const waitForFileContent = async (
	filePath: string,
	predicate: (content: string) => boolean,
	timeoutMs = 15_000,
): Promise<string> => {
	const deadline = performance.now() + timeoutMs;
	let lastContent = '';
	while (performance.now() < deadline) {
		try {
			lastContent = await fs.readFile(filePath, 'utf8');
			if (predicate(lastContent)) {
				return lastContent;
			}
		} catch {}
		await delay(40);
	}
	throw new Error(`Timed out waiting for ${filePath}. Last content:\n${lastContent}`);
};

const waitForOutput = async (
	getOutput: () => string,
	predicate: (output: string) => boolean,
	timeoutMs = 15_000,
): Promise<string> => {
	const deadline = performance.now() + timeoutMs;
	while (performance.now() < deadline) {
		const output = getOutput();
		if (predicate(output)) {
			return output;
		}
		await delay(40);
	}
	throw new Error(`Timed out waiting for output. Current output:\n${getOutput()}`);
};

const startWatcher = (
	cwd: string,
	args: string[],
	watchFlag = '--watch',
) => {
	const child = spawn(process.execPath, [cliPath, watchFlag, ...args], {
		cwd,
		stdio: [
			'ignore',
			'pipe',
			'pipe',
		],
	});
	let stdout = '';
	let stderr = '';
	child.stdout.setEncoding('utf8');
	child.stderr.setEncoding('utf8');
	child.stdout.on('data', (chunk: string) => {
		stdout += chunk;
	});
	child.stderr.on('data', (chunk: string) => {
		stderr += chunk;
	});
	const exit = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>;
	return {
		child,
		exit,
		getStdout: () => stdout,
		getStderr: () => stderr,
	};
};

const stopWatcher = async (child: ChildProcess) => {
	if (child.exitCode !== null || child.signalCode !== null) {
		return;
	}
	const exited = once(child, 'exit');
	child.kill('SIGINT');
	const settled = await Promise.race([
		exited.then(() => true),
		delay(3000).then(() => false),
	]);
	if (!settled && child.exitCode === null && child.signalCode === null) {
		child.kill('SIGKILL');
		await exited;
	}
};

describe('--watch', () => {
	test('--help shows the watch flag', async () => {
		const result = await mdeval(['--help']);
		expect(result.stdout).toMatch(/-w,\s+--watch/);
		expect(result.stdout).toContain('Re-evaluate on file changes');
	});

	test('re-evaluates on .md change with --watch, -w, and --watch=true', async () => {
		for (const flag of ['--watch', '-w', '--watch=true']) {
			await using fixture = await createFixture({
				'data.md': '<!--mdeval\nconst v = 1;\n-->\n\nValue: <!--mdeval v-->0<!--/mdeval-->\n',
			});
			const dataPath = fixture.getPath('data.md');
			const watcher = startWatcher(fixture.path, ['data.md'], flag);
			try {
				await waitForFileContent(dataPath, content => content.includes('-->1<'));
				await fs.writeFile(
					dataPath,
					'<!--mdeval\nconst v = 42;\n-->\n\nValue: <!--mdeval v-->1<!--/mdeval-->\n',
					'utf8',
				);
				await waitForFileContent(dataPath, content => content.includes('-->42<'));
			} finally {
				await stopWatcher(watcher.child);
			}
		}
	});

	test('re-evaluates when imported .ts or .json files change', async () => {
		await using fixture = await createFixture({
			'helper.ts': 'export const value: number = 1;\n',
			'config.json': '{"label":"a"}\n',
			'data.md': [
				'<!--mdeval',
				'import { value } from "./helper.ts";',
				'import config from "./config.json" with { type: "json" };',
				'const summary = `${config.label}:${value}`;',
				'-->',
				'',
				'Summary: <!--mdeval summary-->old<!--/mdeval-->',
				'',
			].join('\n'),
		});
		const dataPath = fixture.getPath('data.md');
		const watcher = startWatcher(fixture.path, ['data.md']);
		try {
			await waitForFileContent(dataPath, content => content.includes('-->a:1<'));
			await fs.writeFile(fixture.getPath('helper.ts'), 'export const value: number = 2;\n', 'utf8');
			await waitForFileContent(dataPath, content => content.includes('-->a:2<'));
			await fs.writeFile(fixture.getPath('config.json'), '{"label":"b"}\n', 'utf8');
			await waitForFileContent(dataPath, content => content.includes('-->b:2<'));
		} finally {
			await stopWatcher(watcher.child);
		}
	});

	test('repairing a broken shared dependency re-evaluates all affected documents', async () => {
		const document = [
			'<!--mdeval',
			'import { v } from "./dep.mjs";',
			'-->',
			'',
			'Value: <!--mdeval v-->0<!--/mdeval-->',
			'',
		].join('\n');
		await using fixture = await createFixture({
			'dep.mjs': 'export const v = 42;\n',
			'a.md': document,
			'b.md': document,
		});
		const aPath = fixture.getPath('a.md');
		const bPath = fixture.getPath('b.md');
		const depPath = fixture.getPath('dep.mjs');
		const watcher = startWatcher(fixture.path, ['a.md', 'b.md']);
		try {
			await waitForFileContent(aPath, content => content.includes('-->42<'));
			await waitForFileContent(bPath, content => content.includes('-->42<'));

			// Break the shared dependency so both documents fail evaluation
			await fs.writeFile(depPath, 'throw new Error("broken");\n', 'utf8');
			await waitForOutput(
				watcher.getStderr,
				stderr => stderr.includes('a.md') && stderr.includes('b.md'),
			);

			// Restore the shared dependency without touching either document
			await fs.writeFile(depPath, 'export const v = 43;\n', 'utf8');
			await waitForFileContent(aPath, content => content.includes('-->43<'));
			await waitForFileContent(bPath, content => content.includes('-->43<'));
		} finally {
			await stopWatcher(watcher.child);
		}
	});

	test('keeps transitive dependencies watched across passes and retires removed ones', async () => {
		await using fixture = await createFixture({
			'leaf.mjs': 'export const leaf = "L1";\n',
			'mid.mjs': 'export { leaf } from "./leaf.mjs";\n',
			'counter.txt': '0',
			'data.md': [
				'<!--mdeval',
				'import fs from "node:fs";',
				'import { leaf } from "./mid.mjs";',
				'const count = Number(fs.readFileSync("counter.txt", "utf8")) + 1;',
				'fs.writeFileSync("counter.txt", String(count));',
				'-->',
				'',
				'Value: <!--mdeval leaf-->old<!--/mdeval-->',
				'',
			].join('\n'),
		});
		const dataPath = fixture.getPath('data.md');
		const watcher = startWatcher(fixture.path, ['data.md']);
		try {
			await waitForFileContent(dataPath, content => content.includes('-->L1<'));

			// Edit the markdown file first, then edit the transitive leaf
			const currentData = await fs.readFile(dataPath, 'utf8');
			await fs.writeFile(
				dataPath,
				currentData.replace('Value:', 'Result:'),
				'utf8',
			);
			await waitForFileContent(dataPath, content => content.includes('Result: <!--mdeval leaf-->L1<'));
			await fs.writeFile(fixture.getPath('leaf.mjs'), 'export const leaf = "L2";\n', 'utf8');
			await waitForFileContent(dataPath, content => content.includes('-->L2<'));

			// Remove the import so leaf.mjs is retired after a clean pass
			await fs.writeFile(
				dataPath,
				[
					'<!--mdeval',
					'import fs from "node:fs";',
					'const count = Number(fs.readFileSync("counter.txt", "utf8")) + 1;',
					'fs.writeFileSync("counter.txt", String(count));',
					'const leaf = "static";',
					'-->',
					'',
					'Result: <!--mdeval leaf-->L2<!--/mdeval-->',
					'',
				].join('\n'),
				'utf8',
			);
			await waitForFileContent(dataPath, content => content.includes('-->static<'));
			await delay(200);
			const countAfterRemoval = Number(await fixture.readFile('counter.txt', 'utf8'));

			await fs.writeFile(fixture.getPath('leaf.mjs'), 'export const leaf = "L3";\n', 'utf8');
			await delay(500);
			expect(Number(await fixture.readFile('counter.txt', 'utf8'))).toBe(countAfterRemoval);
		} finally {
			await stopWatcher(watcher.child);
		}
	});

	test('self-writes do not trigger an extra evaluation pass', async () => {
		await using fixture = await createFixture({
			'counter.txt': '0',
			'data.md': [
				'<!--mdeval',
				'import fs from "node:fs";',
				'const count = Number(fs.readFileSync("counter.txt", "utf8")) + 1;',
				'fs.writeFileSync("counter.txt", String(count));',
				'const v = 1;',
				'-->',
				'',
				'Value: <!--mdeval v-->0<!--/mdeval-->',
				'',
			].join('\n'),
		});
		const dataPath = fixture.getPath('data.md');
		const watcher = startWatcher(fixture.path, ['data.md']);
		try {
			await waitForFileContent(dataPath, content => content.includes('-->1<'));
			await delay(500);
			expect(Number(await fixture.readFile('counter.txt', 'utf8'))).toBe(1);
		} finally {
			await stopWatcher(watcher.child);
		}
	});

	test('starts watching with zero initial matches and picks up newly added glob files', async () => {
		await using fixture = await createFixture({});
		const watcher = startWatcher(fixture.path, ['*.md']);
		try {
			await delay(300);
			expect(watcher.child.exitCode).toBe(null);

			const dataPath = fixture.getPath('added.md');
			await fs.writeFile(
				dataPath,
				'<!--mdeval\nconst v = 7;\n-->\n\nValue: <!--mdeval v-->0<!--/mdeval-->\n',
				'utf8',
			);
			await waitForFileContent(dataPath, content => content.includes('-->7<'));
		} finally {
			await stopWatcher(watcher.child);
		}
	});

	test('exits 0 on SIGINT after recovering from an evaluation error', async () => {
		await using fixture = await createFixture({
			'data.md': '<!--mdeval\nconst v = missingHelper();\n-->\n\nValue: <!--mdeval v-->old<!--/mdeval-->\n',
		});
		const dataPath = fixture.getPath('data.md');
		const watcher = startWatcher(fixture.path, ['data.md']);
		try {
			await waitForOutput(watcher.getStderr, stderr => stderr.includes('missingHelper'));
			await fs.writeFile(
				dataPath,
				'<!--mdeval\nconst v = "ok";\n-->\n\nValue: <!--mdeval v-->old<!--/mdeval-->\n',
				'utf8',
			);
			await waitForFileContent(dataPath, content => content.includes('-->ok<'));
			await waitForOutput(watcher.getStdout, stdout => stdout.includes('data.md'));
			await delay(150);

			watcher.child.kill('SIGINT');
			const [code, signal] = await watcher.exit;
			expect(signal === 'SIGINT' ? 0 : code).toBe(0);
		} finally {
			await stopWatcher(watcher.child);
		}
	});
});
