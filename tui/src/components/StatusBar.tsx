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
  /** Short session id of the open conversation: what you retype to resume it. */
  session: string | null;
  position: string;
  status: Status | null;
  width: number;
}) {
  const badge = ` ${props.mode.label} `;
  const right = truncate(
    props.status ? props.status.text : props.hint,
    Math.max(10, Math.floor(props.width / 2)),
  );

  // The session id is the one thing on this bar that appears nowhere else, so
  // when the terminal is narrow the conversation title gives up its columns
  // first: the title is already in the sidebar and above the transcript.
  const budget = Math.max(1, props.width - badge.length - right.length - 3);
  const fixed = [props.project, props.session, props.position].filter(present);
  const room = budget - fixed.join(' · ').length - 3;
  const left =
    room >= 8
      ? [props.project, truncate(props.branch, room), props.session, props.position]
          .filter(present)
          .join(' · ')
      : truncate(fixed.join(' · '), budget);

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

function present(part: string | null): part is string {
  return part !== null && part !== '';
}
