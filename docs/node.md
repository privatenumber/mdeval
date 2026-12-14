# Node.js usage

`.md` files with mdeval script blocks are ES modules. A Node.js script can import their exports, which is useful for validation tools, migrations, or any code that reads data from a Markdown knowledge base.

## Evaluate files

Use `mdeval/api` to preview changes or generate documentation in memory. Only evaluate trusted files. Scripts run with full Node.js access and can change files even when you only request a preview.

```js
import { evaluate, resolveFiles } from 'mdeval/api'

const cwd = './docs'
const files = await resolveFiles(['**/*.md', '!drafts/**'], { cwd })
for (const result of await evaluate(files, { cwd })) {
    if (result.changed) {
        console.log(result.path, result.output)
    }
}
```

`resolveFiles(args, { cwd })` accepts file paths, directories, and glob patterns. It returns a deduplicated array of paths, or an empty array if no files match. It checks the filesystem without reading file contents. Resolution failures reject with an `AggregateError` whose `errors` contains `Error` instances.

`evaluate(files, { cwd })` takes exact file paths. Use `resolveFiles` first when you need to expand directories or globs. Relative paths use `cwd`, which defaults to the current directory and also sets the scripts' working directory. Imports resolve relative to each Markdown module. Pass all files together to share imports in one Node.js child process. Each call starts with a fresh module cache. Script output goes to the terminal, separately from results.

`evaluate` returns results in input order. If multiple paths resolve to the same absolute path, it keeps the first spelling. Each `Evaluation` has `path`, `onlyMdeval` (a document that contains only script blocks and whitespace), and `leaks` (marker warnings for the output). If `changed` is `true`, the result includes the original `source` and rendered `output`. If `changed` is `false`, both fields are absent. The API does not write the rendered text.

File evaluation failures, including missing files, reject the batch with an `AggregateError`. Its `errors` array contains `EvaluationFailure` objects with `path`, `location`, and `message`. A child that exits without completing the batch rejects the call even if its exit code was zero.

## Inspect Markdown without running it

```js
import { parse, compile } from 'mdeval/api'

const document = parse('Count: <!--mdeval 1 + 1-->0<!--/mdeval-->')
console.log(document.markers, document.scriptBlocks, document.leaks)
console.log(compile(document, 'example.md'))
```

- `parse(source)` returns a `MarkdownDocument` with `source`, `markers`, `scriptBlocks`, `onlyMdeval`, and `leaks`. Marker and script block offsets are zero-based JavaScript string indexes. A `MarkdownParseError` includes the failing `offset`.
- `document.leaks` computes diagnostics on first access. Each `RenderedLeak` gives the delimiter and its one-based line and column where GitHub does not render it as a comment.
- `compile(document, filePath)` returns the loader's module source with an inline source map for the supplied path. It can contain TypeScript and depends on the [loader](#import-md-files) runtime. You can compile the same document again without parsing it.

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
