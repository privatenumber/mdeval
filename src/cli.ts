import fs from 'node:fs/promises';
import path from 'node:path';
import { styleText } from 'node:util';
import { cli } from 'cleye';
import packageJson from '../package.json' with { type: 'json' };
import { formatErrorLocation } from './cli/error-location.ts';
import { resolveFiles } from './resolve-files.ts';
import { evaluateFile } from './evaluate-file.ts';

// Warnings go to stderr, so color depends on stderr, not stdout
const WARNING_PREFIX = styleText('yellow', 'Warning:', { stream: process.stderr });

const argv = cli({
	name: packageJson.name,
	version: packageJson.version,
	strictFlags: true,
	flags: {
		check: {
			type: Boolean,
			description: 'Report files with outdated values instead of rewriting them',
		},
	},
	parameters: ['<files...>'],
});

const files = await resolveFiles(argv._.files).catch((error: unknown) => {
	if (!(error instanceof AggregateError)) {
		throw error;
	}
	for (const failure of error.errors) {
		console.error(failure instanceof Error ? failure.message : failure);
	}
	process.exitCode = 1;
});
if (files?.length === 0) {
	console.error('No files matched the given patterns');
	process.exitCode = 1;
}

// Markdown scripts can call process.exit() or reset process.exitCode, so the code is
// decided on exit: 0 only when every file finished and none failed
let failed = false;
let completed = false;
process.on('exit', () => {
	if (failed || !completed) {
		process.exitCode = 1;
	}
});
await Promise.all(files?.map(async (file) => {
	try {
		const resolvedPath = path.resolve(file);
		const result = await evaluateFile(resolvedPath, { check: argv.flags.check });
		if (result.onlyMdeval) {
			console.warn(`${WARNING_PREFIX} ${file} has no markdown content outside of mdeval blocks`);
		}

		if (result.changed) {
			if (argv.flags.check) {
				failed = true;
			} else {
				await fs.writeFile(resolvedPath, result.output, 'utf8');
			}
			console.log(file);
		}

		// Validate the content on disk, including in check mode where it is not rewritten.
		for (const leak of result.leaks) {
			console.warn(
				`${WARNING_PREFIX} ${file}:${leak.line}:${leak.column} \`${leak.delimiter}\` does not render as a comment on GitHub`,
			);
		}
	} catch (error) {
		console.error(`Error processing ${formatErrorLocation(error, file)}:`, error instanceof Error ? error.message : error);
		failed = true;
	}
}) ?? []);
completed = true;
