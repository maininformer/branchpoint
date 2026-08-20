import { Box, Text } from 'ink';
import { truncate } from '../format.js';

export interface Status {
  kind: 'info' | 'error';
  text: string;
}

export interface ModeBadge {
  label: string;
  color: string;
}

export function StatusBar(props: {
  mode: ModeBadge;
  hint: string;
  project: string;
  branch: string;
  position: string;
  status: Status | null;
  width: number;
}) {
  const badge = ` ${props.mode.label} `;
  const right = truncate(
    props.status ? props.status.text : props.hint,
    Math.max(10, Math.floor(props.width / 2)),
  );
  const left = truncate(
    `${props.project} · ${props.branch} · ${props.position}`,
    Math.max(1, props.width - badge.length - right.length - 3),
  );

  return (
    <Box width={props.width}>
      <Text backgroundColor={props.mode.color} color="black" bold>
        {badge}
      </Text>
      <Text wrap="truncate-end">{` ${left}`}</Text>
      <Box flexGrow={1} />
      <Text
        color={props.status?.kind === 'error' ? 'red' : undefined}
        dimColor={props.status === null}
        wrap="truncate-end"
      >
        {`${right} `}
      </Text>
    </Box>
  );
}
