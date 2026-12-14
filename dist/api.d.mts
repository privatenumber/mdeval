declare const COMMENT_TAG = "<!--mdeval";
declare const MARKER_CLOSE = "<!--/mdeval-->";

type RenderedLeak = Readonly<{
    delimiter: typeof COMMENT_TAG | typeof MARKER_CLOSE;
    line: number;
    column: number;
}>;

type Evaluation = {
    path: string;
    onlyMdeval: boolean;
    leaks: readonly RenderedLeak[];
} & ({
    changed: false;
} | {
    changed: true;
    source: string;
    output: string;
});

declare const resolveFiles: (args: readonly string[], { cwd }?: {
    cwd?: string;
}) => Promise<string[]>;

type Marker = Readonly<{
    expression: string;
    start: number;
    end: number;
}>;
declare class MarkdownParseError extends Error {
    readonly offset: number;
    constructor(message: string, offset: number);
}
type ScriptBlock = Readonly<{
    content: string;
    contentStart: number;
    start: number;
    end: number;
}>;
type MarkdownDocument = Readonly<{
    source: string;
    scriptBlocks: readonly ScriptBlock[];
    markers: readonly Marker[];
    onlyMdeval: boolean;
    leaks: readonly RenderedLeak[];
}>;
declare const parseMarkdown: (source: string) => MarkdownDocument;

declare const compile: (document: MarkdownDocument, filePath: string) => string;

type EvaluationFailure = {
    path: string;
    location: string;
    message: string;
};
declare const evaluate: (files: readonly string[], { cwd }?: {
    cwd?: string | undefined;
}) => Promise<Evaluation[]>;

export { MarkdownParseError, compile, evaluate, parseMarkdown as parse, resolveFiles };
export type { Evaluation, EvaluationFailure, MarkdownDocument, Marker, RenderedLeak, ScriptBlock };
