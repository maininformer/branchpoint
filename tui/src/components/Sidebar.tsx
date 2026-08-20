import { Box, Text } from 'ink';
import { plural, relative, truncate } from '../format.js';
import type { TreeRow } from '../tree.js';

export function Sidebar(props: {
  rows: TreeRow[];
  cursorId: string | null;
  activeBranchId: string | null;
  focused: boolean;
  width: number;
  height: number;
}) {
  const inner = Math.max(4, props.width - 2);
  const cursor = props.rows.findIndex((r) => r.branch.id === props.cursorId);
  // One row is held back for the meta line the cursor draws under itself.
  const capacity = Math.max(1, props.height - 3);
  const start = Math.min(
    Math.max(0, cursor - Math.floor(capacity / 2)),
    Math.max(0, props.rows.length - capacity),
  );
  const visible = props.rows.slice(start, start + capacity);

  return (
    <Box flexDirection="column" width={props.width} height={props.height} paddingX={1}>
      <Text bold>
        Branch<Text color="cyan">point</Text>
      </Text>
      <Text color={props.focused ? 'cyan' : undefined} dimColor={!props.focused}>
        {truncate(`branches (${props.rows.length})`, inner)}
      </Text>

      {props.rows.length === 0 && <Text dimColor>No branches yet.</Text>}

      {visible.map((row) => {
        const b = row.branch;
        const selected = b.id === props.cursorId;
        const indent = '  '.repeat(row.depth);
        const glyph = b.forkPoint ? '⑂ ' : '';
        const label = `${indent}${glyph}${truncate(
          b.title,
          Math.max(1, inner - 2 - indent.length - glyph.length),
        )}`;
        return (
          <Box key={b.id} flexDirection="column">
            <Text wrap="truncate-end">
              <Text color={selected ? 'cyan' : undefined} dimColor={selected && !props.focused}>
                {selected ? '❯ ' : '  '}
              </Text>
              <Text
                bold={b.id === props.activeBranchId}
                color={b.id === props.activeBranchId ? 'cyan' : undefined}
              >
                {label}
              </Text>
            </Text>
            {selected && (
              <Text dimColor wrap="truncate-end">
                {`  ${indent}${truncate(
                  `${plural(b.messageCount, 'message')} · ${relative(b.lastActivity)}`,
                  Math.max(1, inner - 2 - indent.length),
                )}`}
              </Text>
            )}
          </Box>
        );
      })}
    </Box>
  );
}
