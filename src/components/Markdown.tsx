import { useMemo, type ReactNode } from "react";
import { parseMarkdown, type Block, type Inline } from "../lib/markdown";

/** Mímir's Markdown as elements, never as HTML (lib/markdown.ts). */
// Spec: counsel.CHT-7
export function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return <div className="md">{blocks.map((b, i) => <BlockView key={i} block={b} />)}</div>;
}

function spans(children: Inline[]): ReactNode[] {
  return children.map((c, i) => {
    switch (c.kind) {
      case "text":
        return <span key={i}>{c.text}</span>;
      case "strong":
        return <strong key={i}>{spans(c.children)}</strong>;
      case "em":
        return <em key={i}>{spans(c.children)}</em>;
      case "code":
        return <code key={i}>{c.text}</code>;
    }
  });
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case "paragraph":
      return <p>{spans(block.children)}</p>;
    case "heading":
      return <div className={`md-h md-h${Math.min(block.level, 3)}`}>{spans(block.children)}</div>;
    case "list":
      return block.ordered ? (
        <ol start={block.start}>{block.items.map((it, i) => <li key={i}>{spans(it)}</li>)}</ol>
      ) : (
        <ul>{block.items.map((it, i) => <li key={i}>{spans(it)}</li>)}</ul>
      );
    case "code":
      return <pre><code>{block.text}</code></pre>;
    case "quote":
      return <blockquote>{spans(block.children)}</blockquote>;
    case "table":
      return (
        <div className="md-table">
          <table>
            <thead><tr>{block.head.map((c, i) => <th key={i}>{spans(c)}</th>)}</tr></thead>
            <tbody>
              {block.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{spans(c)}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
      );
    case "rule":
      return <hr />;
  }
}
