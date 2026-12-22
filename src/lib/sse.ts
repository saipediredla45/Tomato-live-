export interface ParsedSseMessage {
  id?: string;
  event: string;
  data: string;
}

/**
 * Parses Server-Sent Event blocks from a buffered text chunk.
 * Returns completed messages and any trailing incomplete block for the next chunk.
 */
export function parseSseBuffer(buffer: string): {
  messages: ParsedSseMessage[];
  remainder: string;
} {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');
  const remainder = blocks.pop() ?? '';
  const messages: ParsedSseMessage[] = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    let event = 'message';
    let id: string | undefined;
    const dataLines: string[] = [];

    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue; // SSE comment
      const colonIdx = line.indexOf(':');
      const field = colonIdx >= 0 ? line.slice(0, colonIdx) : line;
      let value = colonIdx >= 0 ? line.slice(colonIdx + 1) : '';
      if (value.startsWith(' ')) value = value.slice(1);

      if (field === 'event') event = value;
      else if (field === 'id') id = value;
      else if (field === 'data') dataLines.push(value);
    }

    if (dataLines.length > 0) {
      messages.push({ id, event, data: dataLines.join('\n') });
    }
  }

  return { messages, remainder };
}
