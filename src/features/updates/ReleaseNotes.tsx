import type { ReactNode } from "react";

/** `**bold**` and `code` inside a line; links show their text only. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\([^)]*\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(<strong key={m.index}>{m[1]}</strong>);
    else if (m[2] !== undefined) out.push(<code key={m.index}>{m[2]}</code>);
    else out.push(m[3]);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * Release notes written in Markdown, shown as plain React elements (never
 * as HTML): headings, bullet lists, code blocks and paragraphs.
 */
export function ReleaseNotes({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let list: string[] = [];
  let para: string[] = [];
  let code: string[] | null = null;
  const flush = () => {
    if (list.length) {
      blocks.push(
        <ul key={blocks.length}>
          {list.map((item, i) => (
            <li key={i}>{inline(item)}</li>
          ))}
        </ul>,
      );
      list = [];
    }
    if (para.length) {
      blocks.push(<p key={blocks.length}>{inline(para.join(" "))}</p>);
      para = [];
    }
  };
  for (const line of lines) {
    if (code) {
      if (line.startsWith("```")) {
        blocks.push(<pre key={blocks.length}>{code.join("\n")}</pre>);
        code = null;
      } else code.push(line);
      continue;
    }
    if (line.startsWith("```")) {
      flush();
      code = [];
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push(<h4 key={blocks.length}>{inline(heading[2] ?? "")}</h4>);
    } else if (item) {
      if (para.length) flush();
      list.push(item[1] ?? "");
    } else if (line.trim() === "" || /^-{3,}$/.test(line.trim())) {
      flush();
    } else if (list.length && /^\s+/.test(line)) {
      list[list.length - 1] += ` ${line.trim()}`;
    } else {
      if (list.length) flush();
      para.push(line.trim());
    }
  }
  if (code) blocks.push(<pre key={blocks.length}>{code.join("\n")}</pre>);
  flush();
  return <div className="release-notes">{blocks}</div>;
}
