import type { NoteDocument } from '@islandbridge/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { copyToClipboard, isSafeHttpUrl } from '../utils/format';
import { IconCheck, IconCopy, IconPin, IconTrash } from './Icons';

export type NoteColorId = 'default' | 'blue' | 'green' | 'amber' | 'rose' | 'purple';

export const NOTE_COLORS: ReadonlyArray<{ id: NoteColorId; label: string }> = [
  { id: 'default', label: 'Obsidian' },
  { id: 'blue', label: 'Sapphire' },
  { id: 'green', label: 'Sage' },
  { id: 'amber', label: 'Amber' },
  { id: 'rose', label: 'Rose' },
  { id: 'purple', label: 'Plum' },
];

export interface MarkdownNoteEditorProps {
  note: NoteDocument;
  saving?: boolean;
  color?: NoteColorId;
  onChangeColor?: (color: NoteColorId) => void;
  onBack?: () => void;
  onChangeTitle: (noteId: string, title: string) => void;
  onChangeBody: (
    noteId: string,
    bodyOrUpdater: string | ((prev: string) => string),
    immediate?: boolean,
  ) => void;
  onTogglePin: () => void;
  onDelete: () => void;
  onFocusChange: (focused: boolean) => void;
  onSaveAttachment: (
    noteId: string,
    mimeType: string,
    bytesBase64: string,
  ) => Promise<string | null>;
  readAttachmentDataUrl: (relPath: string) => Promise<string | null>;
}

interface AttachmentImageProps {
  relPath: string;
  alt: string;
  readAttachmentDataUrl: (relPath: string) => Promise<string | null>;
}

function AttachmentImage({ relPath, alt, readAttachmentDataUrl }: AttachmentImageProps) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void readAttachmentDataUrl(relPath).then((url) => {
      if (!cancelled) setSrc(url);
    });
    return () => {
      cancelled = true;
    };
  }, [relPath, readAttachmentDataUrl]);

  if (!src) {
    return <span className="ib-subtle">[image: {alt || relPath}]</span>;
  }
  return <img className="ib-md-image" src={src} alt={alt || relPath} />;
}

function CodeFence({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = (): void => {
    void copyToClipboard(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="ib-md-fence">
      <div className="ib-md-fence__head">
        <span>{language || 'code'}</span>
        <button type="button" className="ib-btn ib-btn--sm" onClick={handleCopy}>
          {copied ? <IconCheck size={11} /> : <IconCopy size={11} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

const INLINE_TOKEN_RE =
  /!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\n]+)\*|_([^_\n]+)_/g;

function renderInline(
  text: string,
  keyPrefix: string,
  readAttachmentDataUrl: (relPath: string) => Promise<string | null>,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let tokenIdx = 0;
  const regex = new RegExp(INLINE_TOKEN_RE.source, 'g');
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const key = `${keyPrefix}-${tokenIdx++}`;
    if (match[1] !== undefined && match[2] !== undefined) {
      const alt = match[1];
      const imgPath = match[2];
      if (isSafeHttpUrl(imgPath)) {
        nodes.push(<img key={key} className="ib-md-image" src={imgPath} alt={alt} />);
      } else if (
        !imgPath.includes(':') &&
        !imgPath.startsWith('//') &&
        !imgPath.includes('..')
      ) {
        nodes.push(
          <AttachmentImage
            key={key}
            relPath={imgPath}
            alt={alt}
            readAttachmentDataUrl={readAttachmentDataUrl}
          />,
        );
      } else {
        nodes.push(match[0]);
      }
    } else if (match[3] !== undefined && match[4] !== undefined) {
      const label = match[3];
      const href = match[4];
      if (isSafeHttpUrl(href)) {
        nodes.push(
          <a key={key} href={href} target="_blank" rel="noreferrer">
            {label}
          </a>,
        );
      } else {
        nodes.push(label);
      }
    } else if (match[5] !== undefined) {
      nodes.push(
        <code key={key} className="ib-md-code">
          {match[5]}
        </code>,
      );
    } else if (match[6] !== undefined) {
      nodes.push(<strong key={key}>{match[6]}</strong>);
    } else if (match[7] !== undefined || match[8] !== undefined) {
      nodes.push(<em key={key}>{match[7] ?? match[8]}</em>);
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function toggleChecklistLine(body: string, lineIndex: number): string {
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);
  const line = lines[lineIndex];
  if (line === undefined) return body;
  const match = line.match(/^(\s*[-*]\s+\[)([ xX])(\]\s*.*)$/);
  if (!match) return body;
  const nextMark = match[2] === ' ' ? 'x' : ' ';
  lines[lineIndex] = `${match[1]}${nextMark}${match[3]}`;
  return lines.join(eol);
}

function renderMarkdownBlocks(
  body: string,
  onToggleCheck: (lineIndex: number) => void,
  readAttachmentDataUrl: (relPath: string) => Promise<string | null>,
): ReactNode[] {
  const lines = body.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';

    if (/^```/.test(line.trim())) {
      const language = line.trim().slice(3).trim();
      const start = i;
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test((lines[i] ?? '').trim())) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      i += 1; // skip closing fence
      blocks.push(
        <CodeFence key={`fence-${start}`} language={language} code={codeLines.join('\n')} />,
      );
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      const level = heading[1]!.length;
      const content = renderInline(heading[2] ?? '', `h-${i}`, readAttachmentDataUrl);
      if (level === 1) blocks.push(<h1 key={`h-${i}`}>{content}</h1>);
      else if (level === 2) blocks.push(<h2 key={`h-${i}`}>{content}</h2>);
      else blocks.push(<h3 key={`h-${i}`}>{content}</h3>);
      i += 1;
      continue;
    }

    const checkMatch = line.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/);
    if (checkMatch) {
      const checked = checkMatch[1] !== ' ';
      const text = checkMatch[2] ?? '';
      const lineIdx = i;
      blocks.push(
        <label
          key={`chk-${lineIdx}`}
          className={`ib-md-check ${checked ? 'ib-md-check--done' : ''}`}
        >
          <input
            type="checkbox"
            checked={checked}
            aria-label={text || 'Checklist item'}
            onChange={() => onToggleCheck(lineIdx)}
          />
          <span>{renderInline(text, `chk-t-${lineIdx}`, readAttachmentDataUrl)}</span>
        </label>,
      );
      i += 1;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: ReactNode[] = [];
      const start = i;
      while (
        i < lines.length &&
        /^\s*[-*]\s+/.test(lines[i] ?? '') &&
        !/^\s*[-*]\s+\[[ xX]\]\s*/.test(lines[i] ?? '')
      ) {
        const text = (lines[i] ?? '').replace(/^\s*[-*]\s+/, '');
        items.push(<li key={`li-${i}`}>{renderInline(text, `li-${i}`, readAttachmentDataUrl)}</li>);
        i += 1;
      }
      blocks.push(<ul key={`ul-${start}`}>{items}</ul>);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: ReactNode[] = [];
      const start = i;
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? '')) {
        const text = (lines[i] ?? '').replace(/^\s*\d+\.\s+/, '');
        items.push(<li key={`ol-${i}`}>{renderInline(text, `ol-${i}`, readAttachmentDataUrl)}</li>);
        i += 1;
      }
      blocks.push(<ol key={`ol-${start}`}>{items}</ol>);
      continue;
    }

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    blocks.push(
      <p key={`p-${i}`}>{renderInline(line, `p-${i}`, readAttachmentDataUrl)}</p>,
    );
    i += 1;
  }

  return blocks;
}

type ViewMode = 'split' | 'edit' | 'preview';

export function MarkdownNoteEditor({
  note,
  saving,
  color = 'default',
  onChangeColor,
  onBack,
  onChangeTitle,
  onChangeBody,
  onTogglePin,
  onDelete,
  onFocusChange,
  onSaveAttachment,
  readAttachmentDataUrl,
}: MarkdownNoteEditorProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const insertSnippet = (snippet: string): void => {
    const el = textareaRef.current;
    const targetNoteId = note.id;
    const start = el?.selectionStart ?? note.body.length;
    const end = el?.selectionEnd ?? note.body.length;
    onChangeBody(
      targetNoteId,
      (prev) => {
        const prefix = start > 0 && prev[start - 1] !== '\n' ? '\n' : '';
        return `${prev.slice(0, start)}${prefix}${snippet}${prev.slice(end)}`;
      },
      false,
    );
    window.requestAnimationFrame(() => el?.focus());
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageItem = Array.from(items).find((item) => item.type.startsWith('image/'));
    if (!imageItem) return;

    const file = imageItem.getAsFile();
    if (!file) return;

    e.preventDefault();
    const targetNoteId = note.id;
    const selStart = e.currentTarget.selectionStart ?? note.body.length;
    const selEnd = e.currentTarget.selectionEnd ?? note.body.length;
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      const base64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
      if (!base64) return;
      void onSaveAttachment(targetNoteId, file.type || 'image/png', base64).then((relPath) => {
        if (!relPath) return;
        const snippet = `\n![](${relPath})\n`;
        onChangeBody(
          targetNoteId,
          (prev) => {
            const safeStart = Math.max(0, Math.min(selStart, prev.length));
            const safeEnd = Math.max(safeStart, Math.min(selEnd, prev.length));
            return `${prev.slice(0, safeStart)}${snippet}${prev.slice(safeEnd)}`;
          },
          true,
        );
      });
    };
    reader.readAsDataURL(file);
  };

  return (
    <div
      className="ib-keep-editor"
      data-color={color}
      onFocusCapture={() => onFocusChange(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          onFocusChange(false);
        }
      }}
    >
      <div className="ib-row ib-row--between" style={{ gap: 8 }}>
        <div className="ib-row" style={{ gap: 6 }}>
          {onBack && (
            <button
              type="button"
              className="ib-btn ib-btn--sm"
              aria-label="Back to notes"
              onClick={onBack}
            >
              ← Back
            </button>
          )}
          <span className="ib-subtle">{saving ? 'Saving…' : 'Saved'}</span>
        </div>

        <div className="ib-row" style={{ gap: 4 }}>
          <div className="ib-segmented" role="group" aria-label="Editor view">
            {(['split', 'edit', 'preview'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                data-active={viewMode === mode}
                onClick={() => setViewMode(mode)}
              >
                {mode === 'split' ? 'Split' : mode === 'edit' ? 'Edit' : 'Preview'}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`ib-icon-btn ${note.pinned ? 'ib-icon-btn--active' : ''}`}
            aria-label={note.pinned ? 'Unpin note' : 'Pin note'}
            title={note.pinned ? 'Unpin note' : 'Pin note'}
            onClick={onTogglePin}
          >
            <IconPin size={14} />
          </button>
          <button
            type="button"
            className="ib-icon-btn"
            aria-label="Delete note"
            title="Delete note"
            onClick={onDelete}
          >
            <IconTrash size={14} />
          </button>
        </div>
      </div>

      <input
        type="text"
        className="ib-keep-editor__title"
        aria-label="Note title"
        value={note.title}
        placeholder="Title"
        onChange={(e) => onChangeTitle(note.id, e.target.value)}
      />

      {viewMode !== 'preview' && (
        <textarea
          ref={textareaRef}
          className="ib-keep-editor__body"
          aria-label="Note body"
          value={note.body}
          placeholder="Take a note… (Markdown, - [ ] checklists, ```code```, or Ctrl+V image)"
          onChange={(e) => onChangeBody(note.id, e.target.value, false)}
          onPaste={handlePaste}
        />
      )}

      {viewMode !== 'edit' && (
        <div className="ib-md-preview" aria-label="Markdown preview">
          {note.body.trim() ? (
            renderMarkdownBlocks(
              note.body,
              (lineIdx) =>
                onChangeBody(
                  note.id,
                  (prev) => toggleChecklistLine(prev, lineIdx),
                  true,
                ),
              readAttachmentDataUrl,
            )
          ) : (
            <span className="ib-subtle">Nothing to preview yet.</span>
          )}
        </div>
      )}

      <div className="ib-keep-editor__toolbar">
        <div className="ib-row" style={{ gap: 4 }}>
          <button
            type="button"
            className="ib-btn ib-btn--sm"
            onClick={() => insertSnippet('- [ ] ')}
          >
            + Checklist
          </button>
          <button
            type="button"
            className="ib-btn ib-btn--sm"
            onClick={() => insertSnippet('```\n\n```\n')}
          >
            &lt;/&gt; Code
          </button>
        </div>

        {onChangeColor && (
          <div className="ib-row" style={{ gap: 5 }} role="group" aria-label="Note color">
            {NOTE_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                className="ib-keep-swatch"
                data-color={c.id}
                data-active={color === c.id}
                title={c.label}
                aria-label={c.label}
                onClick={() => onChangeColor(c.id)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
