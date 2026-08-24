import { Box, Text } from 'ink';
import { truncate } from '../format.js';
import type { TranscriptLine, Window } from '../layout.js';
import type { PromptRow } from '../prompt.js';

export interface Selection {
  message: number;
  /** Inclusive word range, already ordered. */
  from: number;
  to: number;
}

export function Transcript(props: {
  title: string;
  lines: TranscriptLine[];
  window: Window;
  cursor: number;
  selection: Selection | null;
  prompt: PromptRow[];
  accent: string;
  focused: boolean;
  empty: string | null;
  width: number;
  height: number;
}) {
  const inner = Math.max(4, props.width - 2);
  const visible = props.lines.slice(props.window.start, props.window.end);
  const more = props.window.start > 0;

  return (
    <Box flexDirection="column" width={props.width} height={props.height} paddingX={1}>
      <Text
        bold
        color={props.focused ? props.accent : undefined}
        dimColor={!props.focused}
        wrap="truncate-end"
      >
        {truncate(props.title, inner)}
      </Text>
      <Text dimColor>{more ? '  ⋮' : ' '}</Text>

      {props.empty !== null && <Text dimColor>{props.empty}</Text>}

      {visible.map((line, i) => (
        <Text key={`${props.window.start + i}`} wrap="truncate-end">
          <Text color={props.accent} dimColor={!props.focused}>
            {line.message === props.cursor ? '▌ ' : '  '}
          </Text>
          <Body line={line} selection={props.selection} />
        </Text>
      ))}

      <Box flexGrow={1} />

      {props.prompt.map((row, i) => (
        <Text
          key={`prompt-${i}`}
          dimColor={row.dim === true}
          {...(row.color ? { color: row.color } : {})}
          wrap="truncate-end"
        >
          {row.caret === undefined ? row.text : <Caret text={row.text} at={row.caret} />}
        </Text>
      ))}
    </Box>
  );
}

/**
 * One transcript line, with the selected words drawn in reverse video.
 *
 * A selection is a contiguous run of words, so at most one stretch of any line
 * is inside it and the line splits into three pieces.
 */
function Body(props: { line: TranscriptLine; selection: Selection | null }) {
  const { line, selection } = props;
  const style = {
    dimColor: line.dim === true,
    bold: line.bold === true,
    ...(line.color ? { color: line.color } : {}),
  };

  const picked =
    selection && line.words && line.message === selection.message
      ? line.words.filter((w) => w.word >= selection.from && w.word <= selection.to)
      : [];

  if (picked.length === 0) return <Text {...style}>{line.text}</Text>;

  const head = picked[0];
  const tail = picked[picked.length - 1];
  if (!head || !tail) return <Text {...style}>{line.text}</Text>;
  const from = head.column;
  const to = tail.column + tail.text.length;

  return (
    <>
      <Text {...style}>{line.text.slice(0, from)}</Text>
      <Text {...style} inverse>
        {line.text.slice(from, to)}
      </Text>
      <Text {...style}>{line.text.slice(to)}</Text>
    </>
  );
}

/**
 * The composer's block caret: NORMAL mode sits on a character, so the caret
 * has to be the character, drawn in reverse video rather than beside it.
 */
function Caret(props: { text: string; at: number }) {
  const head = props.text.slice(0, props.at);
  const on = props.text.slice(props.at, props.at + 1) || ' ';
  return (
    <>
      <Text>{head}</Text>
      <Text inverse>{on}</Text>
      <Text>{props.text.slice(props.at + 1)}</Text>
    </>
  );
}
