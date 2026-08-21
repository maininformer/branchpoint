import { Box, Text } from 'ink';
import { truncate } from '../format.js';
import { describeSession, shortId } from '../sessions.js';
import type { BranchSummary } from '../types.js';

/**
 * The resume list.
 *
 * Deliberately flat and ordered by recency rather than by the branch tree:
 * this answers "which conversation was I in", and the tree already answers
 * "how do they relate". The id is the first column because it is the thing
 * you retype on the next `branchpoint --resume`.
 */
export function SessionPicker(props: {
  sessions: readonly BranchSummary[];
  cursor: number;
  width: number;
  height: number;
  cwd: string;
}) {
  const inner = Math.max(20, props.width - 4);
  const capacity = Math.max(1, props.height - 6);
  const start = Math.min(
    Math.max(0, props.cursor - Math.floor(capacity / 2)),
    Math.max(0, props.sessions.length - capacity),
  );
  const visible = props.sessions.slice(start, start + capacity);

  return (
    <Box flexDirection="column" width={props.width} height={props.height} paddingX={2} paddingY={1}>
      <Text bold>
        Resume a conversation<Text dimColor>{` in ${truncate(props.cwd, Math.max(10, inner - 22))}`}</Text>
      </Text>
      <Text> </Text>

      {props.sessions.length === 0 ? (
        <Text dimColor>Nothing to resume here yet. Press Esc to start a new conversation.</Text>
      ) : (
        visible.map((branch, index) => {
          const selected = start + index === props.cursor;
          return (
            <Text key={branch.id} wrap="truncate-end">
              <Text color={selected ? 'cyan' : undefined}>{selected ? '❯ ' : '  '}</Text>
              <Text color={selected ? 'cyan' : undefined} bold={selected}>
                {describeSession(branch, inner - 2)}
              </Text>
            </Text>
          );
        })
      )}

      <Box flexGrow={1} />
      <Text dimColor wrap="truncate-end">
        {truncate(
          props.sessions.length > 0
            ? `j/k move · enter resume · esc cancel · also: branchpoint --resume ${shortId(
                props.sessions[props.cursor]?.sessionId ?? '',
              )}`
            : 'esc cancel · q quit',
          inner,
        )}
      </Text>
    </Box>
  );
}
