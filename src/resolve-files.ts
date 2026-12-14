import fs from 'node:fs/promises';
import path from 'node:path';
import picomatch from 'picomatch';
import { convertPathToPattern, glob, isDynamicPattern } from 'tinyglobby';

const classifyArgument = async (argument: string, cwd?: string) => {
	if (!argument) {
		return { error: 'Expected a nonempty path or pattern' };
	}
	try {
		const file = cwd && !path.isAbsolute(argument) ? path.join(cwd, argument) : argument;
		const stat = await fs.stat(file);
		if (stat.isDirectory()) {
			const directory = argument.replace(/[\\/]$/, '') || argument;
			return { pattern: `${convertPathToPattern(directory)}/**/*.md` };
		}
		if (stat.isFile()) {
			return { file: argument };
		}
		return { error: `${argument}: not a file` };
	} catch (error) {
		const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
		if (code === 'ENOENT' || code === 'ENOTDIR') {
			return isDynamicPattern(argument)
				? { pattern: argument }
				: { error: `${argument}: file does not exist` };
		}
		const message = typeof code === 'string' ? code : (error instanceof Error ? error.message : error);
		return { error: `${argument}: ${message}` };
	}
};

export const uniqueFiles = (files: readonly string[], cwd: string): string[] => {
	const seen = new Set<string>();
	return files.filter((file) => {
		const resolved = path.resolve(cwd, file);
		if (seen.has(resolved)) {
			return false;
		}
		seen.add(resolved);
		return true;
	});
};

export const resolveFiles = async (
	args: readonly string[],
	{ cwd }: { cwd?: string } = {},
): Promise<string[]> => {
	const classified = await Promise.all(args.map(argument => classifyArgument(argument, cwd)));
	const errors = classified.flatMap(result => (result.error === undefined ? [] : [result.error]));
	if (errors.length > 0) {
		throw new AggregateError(errors.map(message => new Error(message)), errors.join('\n'));
	}
	const literals = classified.flatMap(result => (result.file === undefined ? [] : [result.file]));
	const patterns = classified.flatMap(result => (
		result.pattern === undefined ? [] : [result.pattern]
	));
	const exclusions: string[] = [];
	const normal: string[] = [];
	const dependencies: string[] = [];
	for (const pattern of patterns) {
		const scan = picomatch.scan(pattern);
		if (scan.negated) {
			exclusions.push(pattern);
		} else if (scan.base.split('/').includes('node_modules')) {
			dependencies.push(pattern);
		} else {
			normal.push(pattern);
		}
	}
	const [normalMatches, dependencyMatches] = await Promise.all([
		normal.length > 0
			? glob([...normal, ...exclusions], {
				cwd,
				ignore: ['**/node_modules/**'],
			})
			: [],
		dependencies.length > 0 ? glob([...dependencies, ...exclusions], { cwd }) : [],
	]).catch((error: unknown) => {
		throw new AggregateError([error], error instanceof Error ? error.message : String(error));
	});
	return uniqueFiles([...literals, ...normalMatches, ...dependencyMatches], cwd ?? '.');
};
