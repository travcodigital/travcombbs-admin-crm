import { Fragment, type ReactNode } from "react";

/**
 * Lightweight Markdown for Veco replies: paragraphs, ### headings, bullet / numbered lists (one nesting level),
 * pipe tables, **bold**, *italic* and `code`. Renders React nodes only (no HTML injection).
 */

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g;

function inline(text: string): ReactNode[] {
  return text.split(INLINE).filter(Boolean).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i} className="font-semibold text-slate-900">{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) return <code key={i} className="figure rounded bg-slate-100 px-1 py-px text-[12px] text-slate-900">{part.slice(1, -1)}</code>;
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) return <em key={i}>{part.slice(1, -1)}</em>;
    return part;
  });
}

const BULLET = /^(\s*)[-*•]\s+(.*)$/;
const NUMBERED = /^(\s*)(\d+)[.)]\s+(.*)$/;
const HEADING = /^#{1,4}\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function VecoMarkdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    if (line.trim().startsWith("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(cells(lines[i++]));
      blocks.push(
        <div key={blocks.length} className="relative -mx-0.5 overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <tr>{head.map((h, k) => <th key={k} className="whitespace-nowrap px-2.5 py-1.5">{inline(h)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, k) => (
                <tr key={k} className="border-t border-slate-200">
                  {head.map((_, c) => <td key={c} className="px-2.5 py-1.5 align-top tabular-nums text-slate-800">{inline(r[c] ?? "")}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push(<p key={blocks.length} className="mt-1 border-t border-slate-100 pt-2 text-[13px] font-semibold tracking-[-0.005em] text-slate-900 first:mt-0 first:border-0 first:pt-0">{inline(heading[1])}</p>);
      i++;
      continue;
    }

    if (BULLET.test(line) || NUMBERED.test(line)) {
      const ordered = NUMBERED.test(line);
      const items: { depth: number; text: string; n?: string }[] = [];
      while (i < lines.length && (BULLET.test(lines[i]) || NUMBERED.test(lines[i]))) {
        const b = BULLET.exec(lines[i]);
        const n = NUMBERED.exec(lines[i]);
        const [indent, content, num] = b ? [b[1], b[2], undefined] : [n![1], n![3], n![2]];
        items.push({ depth: indent.length >= 2 ? 1 : 0, text: content, n: num });
        i++;
      }
      blocks.push(
        <ul key={blocks.length} className="space-y-1">
          {items.map((it, k) => (
            <li key={k} className={it.depth ? "ml-4 flex gap-2" : "flex gap-2"}>
              {ordered && it.n ? <span className="figure shrink-0 text-[12px] leading-5 text-slate-400">{it.n}.</span>
                : <span aria-hidden className={it.depth ? "mt-[8px] size-1 shrink-0 rounded-full bg-slate-500" : "mt-[7px] size-1.5 shrink-0 rounded-full bg-slate-400"} />}
              <span className="min-w-0">{inline(it.text)}</span>
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !BULLET.test(lines[i]) && !NUMBERED.test(lines[i]) && !HEADING.test(lines[i]) && !lines[i].trim().startsWith("|")) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    blocks.push(<p key={blocks.length}>{para.map((p, k) => <Fragment key={k}>{k ? <br /> : null}{inline(p)}</Fragment>)}</p>);
  }
  return <div className="space-y-2 break-words">{blocks}</div>;
}
