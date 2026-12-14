# Node.js usage

`.md` files with mdeval script blocks are ES modules. A Node.js script can import their exports, which is useful for validation tools, migrations, or any code that reads data from a Markdown knowledge base.

## Evaluate files

Use `mdeval/api` to preview changes or generate documentation in memory. Only evaluate trusted files. Scripts run with full Node.js access and can change files even when you only request a preview.

```js
import { evaluate } from 'mdeval/api'

const results = await evaluate(['**/*.md', '!drafts/**'], { cwd: './docs' })
for (const { path, changed, output } of results) {
    if (changed) {
        console.log(path, output)
    }
}
```

Pass one array of file paths, directories or glob patterns. `cwd` defaults to the current directory. It sets the base for relative paths and the working directory of the scripts. Imports resolve relative to each Markdown module. Pass all inputs together to share imports in one Node.js child process. The next call starts with a fresh module cache. Script output goes to the terminal, separately from results.

`evaluate` returns an array in file resolution order. Each `Evaluation` contains `path` (as resolved, relative to `cwd` for relative inputs), `source`, `output`, `changed`, `onlyMdeval` (no visible content outside script blocks) and `leaks` (marker warnings for the output). The API does not write the rendered text. A glob with no matches returns an empty array.

Missing paths and file evaluation errors reject the batch with an `AggregateError`. Its `errors` contain `Error` instances for resolution failures or `EvaluationFailure` objects with `path`, `location` and `message` for evaluation failures. A child that exits without completing the batch rejects the call even if its exit code was zero.

## Inspect Markdown without running it

```js
import {
    parse, compile, findRenderedLeaks, resolveFiles
} from 'mdeval/api'

const { files, errors } = await resolveFiles(['docs/**/*.md'])
const source = 'Count: <!--mdeval 1 + 1-->0<!--/mdeval-->'
const parsed = parse(source)
console.log(parsed.markers, parsed.scriptBlocks)
console.log(findRenderedLeaks(source))
const moduleSource = compile(source, 'example.md', parsed)
```

- `resolveFiles(patterns, { cwd })` expands directories and globs, deduplicates paths, and reports resolution errors as strings. It does not read file contents.
- `parse(source)` returns a `ParseResult` with script blocks and markers. Offsets are zero-based JavaScript string indexes. A `MarkdownParseError` includes the failing `offset`.
- `compile(source, filePath, parsed?)` returns the loader's module source with an inline source map. Pass the parse result for that exact source to reuse it. The module can contain TypeScript and depends on the [loader](#import-md-files) runtime.
- `findRenderedLeaks(source)` returns `RenderedLeak` entries with the delimiter and one-based line and column for markers that would appear as text on GitHub.

## Import `.md` files

Run the script with the mdeval loader:

```bash
node --import mdeval/loader ./script.js
```

The script can then use ordinary static imports of `.md` files:

```js
// script.js
import { contacts } from './CONTACTS.md'

console.log(contacts)
```

`--import mdeval/loader` registers the loader before the script's imports are resolved, so static imports of `.md` files work. Without it, Node.js cannot load `.md` files. The loader also defines the `block` and `$` helpers as globals, which mdeval code in `.md` files expects.

Importing a `.md` file runs only its script blocks, not its markers, and does not change the file.

## TypeScript scripts

The script can be TypeScript, because Node.js strips types from `.ts` files:

```bash
node --import mdeval/loader ./script.ts
```

With [type checking](./type-checking.md) set up and the script in `include`, `tsc` checks the script against the types of the `.md` exports.

## Run a `.md` file directly

The loader can also run a `.md` file's script blocks:

```bash
node --import mdeval/loader ./TODOS.md
```

## Helpers without the loader

`import { block, $ } from 'mdeval'` returns the helpers without side effects: it neither defines globals nor registers the loader. In `.js` and `.ts` files, prefer this import over the globals, which exist only when the loader or the CLI defined them.

## Stack traces

The loader enables source maps, so runtime errors from a `.md` file report its original lines and columns.
