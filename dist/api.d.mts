declare const resolveFiles: (args: readonly string[], { cwd }?: {
    cwd?: string;
}) => Promise<{
    files: string[];
    errors: string[];
}>;

declare const evaluateFile: (file: string) => Promise<{
    path: string;
    source: string;
    output: string;
    changed: boolean;
    onlyMdeval: boolean;
}>;

type Marker = {
    expression: string;
    start: number;
    end: number;
};
declare class MarkdownParseError extends Error {
    readonly offset: number;
    constructor(message: string, offset: number);
}
declare const COMMENT_TAG = "<!--mdeval";
declare const MARKER_CLOSE = "<!--/mdeval-->";
type ScriptBlock = {
    content: string;
    contentStart: number;
    start: number;
    end: number;
};
type ParseResult = {
    scriptBlocks: ScriptBlock[];
    markers: Marker[];
};
declare const parseMarkdown: (source: string) => ParseResult;

type RenderedLeak = {
    delimiter: typeof COMMENT_TAG | typeof MARKER_CLOSE;
    line: number;
    column: number;
};
declare const findRenderedLeaks: (source: string) => RenderedLeak[];

declare const compile: (source: string, filePath: string, parsed?: ParseResult) => string;

type Evaluation = Awaited<ReturnType<typeof evaluateFile>> & {
    leaks: RenderedLeak[];
};
type EvaluationFailure = {
    path: string;
    location: string;
    message: string;
};
declare const evaluate: (patterns: readonly string[], { cwd }?: {
    cwd?: string | undefined;
}) => Promise<Evaluation[]>;

export { MarkdownParseError, compile, evaluate, findRenderedLeaks, parseMarkdown as parse, resolveFiles };
export type { Evaluation, EvaluationFailure, Marker, ParseResult, RenderedLeak, ScriptBlock };
