import { isSafeMarkdownHref } from '@tessera/schemas';

export type SafeInlineNode =
  | { type: 'text'; text: string }
  | { type: 'bold'; children: SafeInlineNode[] }
  | { type: 'italic'; children: SafeInlineNode[] }
  | { type: 'code'; code: string }
  | { type: 'link'; label: string; href: string };

export type SafeBlockNode =
  | { type: 'heading'; level: 1 | 2 | 3; children: SafeInlineNode[] }
  | { type: 'paragraph'; children: SafeInlineNode[] }
  | { type: 'blockquote'; children: SafeInlineNode[] }
  | { type: 'list'; ordered: boolean; items: SafeInlineNode[][] }
  | { type: 'codeblock'; code: string }
  | { type: 'hr' };

/**
 * Parses a strictly safe inline Markdown subset:
 * - `code`
 * - **bold**
 * - *italic*
 * - [label](url) — strictly http:, https:, or mailto:
 *
 * Raw HTML, images (![...](...)), and unsafe schemes (javascript:, data:, etc.)
 * are emitted as plain literal text so callers never invoke dangerouslySetInnerHTML.
 */
export const parseSafeInline = (input: string): SafeInlineNode[] => {
  const nodes: SafeInlineNode[] = [];
  let cursor = 0;

  const pushText = (text: string) => {
    if (!text) return;
    const last = nodes[nodes.length - 1];
    if (last && last.type === 'text') {
      last.text += text;
    } else {
      nodes.push({ type: 'text', text });
    }
  };

  while (cursor < input.length) {
    const ch = input[cursor];

    // Block image syntax: never render remote images (tracker/leak prevention).
    if (ch === '!' && input[cursor + 1] === '[') {
      const closeBracket = input.indexOf(']', cursor + 2);
      if (closeBracket !== -1 && input[closeBracket + 1] === '(') {
        const closeParen = input.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          pushText(input.slice(cursor, closeParen + 1));
          cursor = closeParen + 1;
          continue;
        }
      }
    }

    // Inline code
    if (ch === '`') {
      const end = input.indexOf('`', cursor + 1);
      if (end > cursor + 1) {
        nodes.push({ type: 'code', code: input.slice(cursor + 1, end) });
        cursor = end + 1;
        continue;
      }
    }

    // Bold **...**
    if (ch === '*' && input[cursor + 1] === '*') {
      const end = input.indexOf('**', cursor + 2);
      if (end > cursor + 2) {
        nodes.push({
          type: 'bold',
          children: parseSafeInline(input.slice(cursor + 2, end)),
        });
        cursor = end + 2;
        continue;
      }
    }

    // Italic *...*
    if (ch === '*' && input[cursor + 1] !== '*') {
      const end = input.indexOf('*', cursor + 1);
      if (end > cursor + 1) {
        nodes.push({
          type: 'italic',
          children: parseSafeInline(input.slice(cursor + 1, end)),
        });
        cursor = end + 1;
        continue;
      }
    }

    // Link [label](url)
    if (ch === '[') {
      const closeBracket = input.indexOf(']', cursor + 1);
      if (closeBracket > cursor + 1 && input[closeBracket + 1] === '(') {
        const closeParen = input.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = input.slice(cursor + 1, closeBracket);
          const rawHref = input.slice(closeBracket + 2, closeParen).trim();
          if (isSafeMarkdownHref(rawHref)) {
            nodes.push({ type: 'link', label, href: rawHref });
          } else {
            pushText(label);
          }
          cursor = closeParen + 1;
          continue;
        }
      }
    }

    pushText(ch ?? '');
    cursor += 1;
  }

  return nodes;
};

const isHorizontalRule = (line: string): boolean =>
  /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line);

const isUnorderedListItem = (line: string): string | null => {
  const match = /^\s*[-*]\s+(.+)$/.exec(line);
  return match?.[1] ?? null;
};

const isOrderedListItem = (line: string): string | null => {
  const match = /^\s*\d+\.\s+(.+)$/.exec(line);
  return match?.[1] ?? null;
};

/**
 * Parses a safe block-level Markdown subset into a typed AST for React rendering.
 */
export const parseSafeMarkdown = (source: string): SafeBlockNode[] => {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: SafeBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i] ?? '';
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing fence
      blocks.push({ type: 'codeblock', code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (isHorizontalRule(rawLine)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading (#, ##, ###)
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch?.[1] && headingMatch[2]) {
      const level = Math.min(3, Math.max(1, headingMatch[1].length)) as 1 | 2 | 3;
      blocks.push({
        type: 'heading',
        level,
        children: parseSafeInline(headingMatch[2]),
      });
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quoteLines.push((lines[i] ?? '').trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({
        type: 'blockquote',
        children: parseSafeInline(quoteLines.join(' ')),
      });
      continue;
    }

    // Unordered list
    const firstUl = isUnorderedListItem(rawLine);
    if (firstUl !== null) {
      const items: SafeInlineNode[][] = [parseSafeInline(firstUl)];
      i += 1;
      while (i < lines.length) {
        const nextItem = isUnorderedListItem(lines[i] ?? '');
        if (nextItem === null) break;
        items.push(parseSafeInline(nextItem));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    // Ordered list
    const firstOl = isOrderedListItem(rawLine);
    if (firstOl !== null) {
      const items: SafeInlineNode[][] = [parseSafeInline(firstOl)];
      i += 1;
      while (i < lines.length) {
        const nextItem = isOrderedListItem(lines[i] ?? '');
        if (nextItem === null) break;
        items.push(parseSafeInline(nextItem));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    // Paragraph (join contiguous non-empty lines that don't start another block)
    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length) {
      const next = lines[i] ?? '';
      const nextTrimmed = next.trim();
      if (
        !nextTrimmed ||
        nextTrimmed.startsWith('```') ||
        nextTrimmed.startsWith('#') ||
        nextTrimmed.startsWith('>') ||
        isHorizontalRule(next) ||
        isUnorderedListItem(next) !== null ||
        isOrderedListItem(next) !== null
      ) {
        break;
      }
      paraLines.push(nextTrimmed);
      i += 1;
    }
    blocks.push({
      type: 'paragraph',
      children: parseSafeInline(paraLines.join(' ')),
    });
  }

  return blocks;
};
