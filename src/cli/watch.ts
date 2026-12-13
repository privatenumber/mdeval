import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import picomatch from 'picomatch';
import { isDynamicPattern } from 'tinyglobby';
import { createIpc, isDependencyMessage } from 'node-watcher-hook/ipc';
import { createFileWatcher, type WatchEvent } from 'node-watcher-hook/watcher';
import { resolveFiles } from './resolve-files.ts';

export type WatchOptions = {
	cliPath: string;
	files: string[];
	check: boolean;
};

const registerUrl = import.meta.resolve('node-watcher-hook/register');

const hashBuffer = (buffer: Buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

const hashFile = async (filePath: string) => {
	try {
		return hashBuffer(await fs.readFile(filePath));
	} catch {
		return undefined;
	}
};

const normalizeDependencyPath = (dependencyPath: string) => {
	if (dependencyPath.startsWith('file:')) {
		try {
			return fileURLToPath(dependencyPath);
		} catch {
			return undefined;
		}
	}
	return path.isAbsolute(dependencyPath) ? dependencyPath : undefined;
};

const isNodeModulesPath = (filePath: string) => (
	filePath.includes(`${path.sep}node_modules${path.sep}`)
	|| filePath.includes('/node_modules/')
);

const shouldWatchDependency = (
	filePath: string,
	packageRoot: string,
	targetsNodeModules: boolean,
) => {
	if (filePath.startsWith(packageRoot)) {
		return false;
	}
	if (!targetsNodeModules && isNodeModulesPath(filePath)) {
		return false;
	}
	return true;
};

const isIgnoredSegment = (
	segment: string,
	targetsNodeModules: boolean,
) => (
	segment.startsWith('.')
	|| (segment === 'node_modules' && !targetsNodeModules)
);

const watchTree = async (
	directory: string,
	watcher: ReturnType<typeof createFileWatcher>,
	watchedDirectories: Set<string>,
	targetsNodeModules: boolean,
) => {
	const resolved = path.resolve(directory);
	if (watchedDirectories.has(resolved)) {
		return;
	}
	watchedDirectories.add(resolved);
	watcher.watchDirectory(resolved);

	let entries;
	try {
		entries = await fs.readdir(resolved, { withFileTypes: true });
	} catch {
		return;
	}

	await Promise.all(entries.map(async (entry) => {
		if (!entry.isDirectory() || isIgnoredSegment(entry.name, targetsNodeModules)) {
			return;
		}
		await watchTree(
			path.join(resolved, entry.name),
			watcher,
			watchedDirectories,
			targetsNodeModules,
		);
	}));
};

const createInputMatcher = (patterns: string[]) => {
	const globs: string[] = [];
	const directories: string[] = [];

	for (const pattern of patterns) {
		if (isDynamicPattern(pattern)) {
			globs.push(pattern);
		} else {
			directories.push(path.resolve(pattern));
		}
	}

	const matchGlob = globs.length > 0 ? picomatch(globs, { dot: false }) : undefined;
	return (filePath: string) => {
		const relative = path.relative(process.cwd(), filePath).split(path.sep).join('/');
		if (matchGlob?.(relative)) {
			return true;
		}
		return directories.some(directory => (
			filePath.startsWith(`${directory}${path.sep}`)
			&& filePath.endsWith('.md')
		));
	};
};

const setupDiscoveryWatches = async (
	patterns: string[],
	watcher: ReturnType<typeof createFileWatcher>,
	watchedFiles: Set<string>,
	watchedDirectories: Set<string>,
	targetsNodeModules: boolean,
) => {
	for (const pattern of patterns) {
		if (isDynamicPattern(pattern)) {
			const scan = picomatch.scan(pattern);
			if (scan.negated) {
				continue;
			}
			const base = scan.base || '.';
			await watchTree(base, watcher, watchedDirectories, targetsNodeModules);
			continue;
		}

		const resolved = path.resolve(pattern);
		try {
			const stat = await fs.stat(resolved);
			if (stat.isDirectory()) {
				await watchTree(resolved, watcher, watchedDirectories, targetsNodeModules);
				continue;
			}
		} catch {}
		watchedFiles.add(resolved);
		watcher.add(resolved);
	}
};

export const runWatch = async ({
	cliPath,
	files: patterns,
	check,
}: WatchOptions): Promise<number> => {
	const packageRoot = `${path.resolve(path.dirname(cliPath), '..')}${path.sep}`;
	const targetsNodeModules = patterns.some(pattern => pattern.includes('node_modules'));
	const watcher = createFileWatcher({ debounce: 50 });
	const watchedFiles = new Set<string>();
	const watchedDirectories = new Set<string>();
	const selfWrites = new Map<string, string>();
	const isInputMatch = createInputMatcher(patterns);

	await setupDiscoveryWatches(
		patterns,
		watcher,
		watchedFiles,
		watchedDirectories,
		targetsNodeModules,
	);

	let stopping = false;
	let lastExitCode = 0;
	let activeChild: ReturnType<typeof spawn> | undefined;
	let runningPass: Promise<void> | undefined;
	let rerunRequested = false;

	const isSelfWrite = async (filePath: string) => {
		const expectedHash = selfWrites.get(filePath);
		if (!expectedHash) {
			return false;
		}
		const currentHash = await hashFile(filePath);
		if (currentHash === expectedHash) {
			return true;
		}
		selfWrites.delete(filePath);
		return false;
	};

	const retireStaleFiles = (observed: Set<string>) => {
		for (const file of watchedFiles) {
			if (!observed.has(file)) {
				watcher.remove(file);
				watchedFiles.delete(file);
			}
		}
		// Removing a stale alias can release a watch shared with a live path.
		for (const file of observed) {
			watcher.add(file);
		}
	};

	const runPass = async () => {
		const { files, errors } = await resolveFiles(patterns);
		if (errors.length > 0) {
			for (const error of errors) {
				console.error(error);
			}
			lastExitCode = 1;
			return;
		}
		if (files.length === 0) {
			lastExitCode = 0;
			return;
		}

		const ipc = createIpc();
		const child = spawn(
			process.execPath,
			[
				'--import',
				registerUrl,
				cliPath,
				...(check ? ['--check'] : []),
				...files,
			],
			{
				stdio: ipc.stdio,
				env: {
					...process.env,
					...ipc.env,
				},
			},
		);
		activeChild = child;

		const observed = new Set<string>();
		for (const file of files) {
			const resolved = path.resolve(file);
			observed.add(resolved);
			watchedFiles.add(resolved);
			watcher.add(resolved);
		}

		const exit = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>;
		const reader = (async () => {
			for await (const message of ipc.read(child)) {
				if (stopping) {
					return;
				}
				if (
					message.type === 'written'
					&& typeof message.path === 'string'
					&& typeof message.hash === 'string'
				) {
					selfWrites.set(message.path, message.hash);
					continue;
				}
				if (isDependencyMessage(message)) {
					const dependencyPath = normalizeDependencyPath(message.path);
					if (
						dependencyPath
						&& shouldWatchDependency(dependencyPath, packageRoot, targetsNodeModules)
					) {
						observed.add(dependencyPath);
						watchedFiles.add(dependencyPath);
						watcher.add(dependencyPath);
					}
				}
			}
		})();

		const [exitResult, readerResult] = await Promise.allSettled([exit, reader]);
		if (activeChild === child) {
			activeChild = undefined;
		}
		if (exitResult.status === 'fulfilled') {
			const [exitCode, signal] = exitResult.value;
			if (exitCode === 0) {
				lastExitCode = 0;
			} else if (!stopping) {
				lastExitCode = exitCode ?? (signal ? 1 : 0);
			}
		}
		if (stopping) {
			return;
		}
		if (readerResult.status === 'rejected') {
			console.error('Dependency reader failed:', readerResult.reason);
			lastExitCode = 1;
			return;
		}
		if (exitResult.status === 'rejected') {
			console.error('Evaluation failed:', exitResult.reason);
			lastExitCode = 1;
			return;
		}
		if (lastExitCode === 0 && !rerunRequested) {
			retireStaleFiles(observed);
		}
	};

	const schedulePass = () => {
		rerunRequested = true;
		if (runningPass) {
			return;
		}
		runningPass = (async () => {
			try {
				while (rerunRequested && !stopping) {
					rerunRequested = false;
					await runPass();
				}
			} finally {
				runningPass = undefined;
			}
		})();
	};

	const handleBatch = async (events: WatchEvent[]) => {
		let shouldRerun = false;
		for (const event of events) {
			if (event.listed) {
				if (await isSelfWrite(event.path)) {
					continue;
				}
				shouldRerun = true;
				continue;
			}
			if (event.type === 'create') {
				try {
					const stat = await fs.stat(event.path);
					const isHiddenOrIgnored = isIgnoredSegment(
						path.basename(event.path),
						targetsNodeModules,
					);
					if (stat.isDirectory() && !isHiddenOrIgnored) {
						await watchTree(event.path, watcher, watchedDirectories, targetsNodeModules);
						shouldRerun = true;
						continue;
					}
				} catch {}
			}
			if (event.type !== 'delete' && isInputMatch(event.path) && !(await isSelfWrite(event.path))) {
				shouldRerun = true;
			}
		}
		if (shouldRerun && !stopping) {
			schedulePass();
		}
	};

	const onSignal = () => {
		stopping = true;
		watcher.close();
		if (activeChild && activeChild.exitCode === null && activeChild.signalCode === null) {
			activeChild.kill('SIGTERM');
		}
	};
	process.once('SIGINT', onSignal);
	process.once('SIGTERM', onSignal);

	await runPass();

	for await (const events of watcher) {
		if (stopping) {
			break;
		}
		await handleBatch(events);
	}

	await runningPass;
	process.removeListener('SIGINT', onSignal);
	process.removeListener('SIGTERM', onSignal);
	return lastExitCode;
};
