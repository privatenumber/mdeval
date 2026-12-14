const NAME = 'mdeval';
export const COMMENT_TAG = `<!--${NAME}`;
export const MARKER_OPEN = `${COMMENT_TAG} `;
export const MARKER_CLOSE = `<!--/${NAME}-->`;
export const COMMENT_CLOSE = '-->';

// `<!--mdeval` followed by a space, LF, or CRLF opens a marker or script block.
// Strings like `<!--mdevalfoo` are not openings.
export const isOpeningAt = (source: string, position: number): boolean => {
	if (!source.startsWith(COMMENT_TAG, position)) {
		return false;
	}
	const after = source[position + COMMENT_TAG.length];
	return after === ' '
		|| after === '\n'
		|| (after === '\r' && source[position + COMMENT_TAG.length + 1] === '\n');
};
