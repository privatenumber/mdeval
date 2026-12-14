import { once } from 'node:events';
import { evaluateFile } from './evaluate-file.ts';
import { formatErrorLocation } from './cli/error-location.ts';
import { findRenderedLeaks } from './find-rendered-leaks.ts';

const errorMessage = (error: unknown) => {
	try {
		return String(error instanceof Error ? error.message : error);
	} catch {
		return 'Could not format the thrown value';
	}
};

const [files] = await once(process, 'message') as [string[]];
const results = await Promise.all(files.map(async (file) => {
	try {
		const result = await evaluateFile(file);
		return {
			...result,
			leaks: findRenderedLeaks(result.output),
		};
	} catch (error) {
		return {
			path: file,
			location: formatErrorLocation(error, file),
			message: errorMessage(error),
		};
	}
}));
process.send!({ mdevalResults: results }, () => process.disconnect!());
