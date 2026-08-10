"use client";

// Agent prose, rendered.
//
// WHY THIS IS HAND-WRITTEN AND NOT A LIBRARY. Two reasons, and the second is
// the real one. This app's dependency list is short on purpose — it is meant to
// be cloned and run by somebody who is not going to audit it — and a markdown
// parser plus its GFM plugin is a large amount of code to add so that a heading
// can be bold. But mostly: everything this renders was written by a model, and
// a renderer that never produces raw HTML is a much easier thing to be sure
// about than one whose safety depends on a `skipHtml` option staying set.
//
// So there is no `dangerouslySetInnerHTML` anywhere below. Every node is a React
// element built from text this file has already looked at, which makes the
// injection question structural rather than a setting.
//
// WHAT IT SUPPORTS is what an answer about bookkeeping actually contains:
// paragraphs, headings, both kinds of list, fenced and inline code, tables,
// bold, italic, links, and rules. Anything it does not recognise renders as the
// text it is, which is the correct failure — a stray `~~` on screen is better
// than a blank paragraph.

import { Fragment, type ReactNode } from "react";

export function Markdown({ children }: { children: string }) {
  return <div className="flex flex-col gap-3">{blocks(children)}</div>;
}

// ------------------------------------------------------------------- blocks

function blocks(source: string): ReactNode[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;

  const key = () => `b${out.length}`;

  while (i < lines.length) {
    const line = lines[i];

    // A fence runs to its closing fence OR to the end of the text. The second
    // case is not a malformed document — it is a streamed answer that was cut
    // off, and swallowing the rest of it would be the wrong way to say so.
    const fence = /^\s*```(\w*)\s*$/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++; // the closing fence, if there was one
      out.push(
        <pre
          key={key()}
          className="m-0 overflow-x-auto rounded-lg border border-[var(--line)] bg-[var(--paper-deep)] px-3 py-2.5 text-[12.5px] leading-[1.6]"
          style={{ fontFamily: "var(--font-mono)" }}
        >
          <code>{body.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const depth = heading[1].length;
      out.push(
        <p
          key={key()}
          className={`m-0 font-semibold tracking-[-0.01em] ${
            depth <= 2 ? "text-[15px] mt-1" : "text-[13.5px]"
          }`}
        >
          {inline(heading[2])}
        </p>,
      );
      i++;
      continue;
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      out.push(<hr key={key()} className="m-0 border-0 border-t border-[var(--rule)]" />);
      i++;
      continue;
    }

    // A table needs its separator row to be a table; without one these are two
    // ordinary paragraphs that happen to contain pipes.
    if (line.includes("|") && /^\s*\|?[\s:-]*-[\s:|-]*\|?\s*$/.test(lines[i + 1] ?? "")) {
      const rows: string[] = [];
      const header = line;
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(lines[i++]);
      out.push(table(key(), header, rows));
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        body.push(lines[i++].replace(/^\s*>\s?/, ""));
      }
      out.push(
        <p
          key={key()}
          className="m-0 border-l-2 border-[var(--rule)] pl-3 text-[13.5px] text-[var(--ink-soft)]"
        >
          {inline(body.join(" "))}
        </p>,
      );
      continue;
    }

    const bullet = /^\s*[-*+]\s+/;
    const numbered = /^\s*\d+[.)]\s+/;
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line);
      const marker = ordered ? numbered : bullet;
      const items: string[] = [];
      // A wrapped item is an indented continuation, not a new one — joining it
      // back on is what keeps a long bullet from becoming two.
      while (i < lines.length && (marker.test(lines[i]) || /^\s{2,}\S/.test(lines[i]))) {
        if (marker.test(lines[i])) items.push(lines[i].replace(marker, ""));
        else if (items.length) items[items.length - 1] += ` ${lines[i].trim()}`;
        i++;
      }
      const Tag = ordered ? "ol" : "ul";
      out.push(
        <Tag
          key={key()}
          className={`m-0 flex flex-col gap-1 pl-5 text-[13.5px] leading-[1.65] ${
            ordered ? "list-decimal" : "list-disc"
          }`}
        >
          {items.map((item, n) => (
            <li key={n} className="pl-0.5">
              {inline(item)}
            </li>
          ))}
        </Tag>,
      );
      continue;
    }

    // A paragraph runs to the next blank line or to the next thing that is not
    // a paragraph.
    const body: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(```|#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(lines[i])
    ) {
      body.push(lines[i++]);
    }
    out.push(
      <p key={key()} className="m-0 text-[13.5px] leading-[1.7]">
        {inline(body.join(" "))}
      </p>,
    );
  }

  return out;
}

const cells = (row: string): string[] =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

function table(key: string, header: string, rows: string[]): ReactNode {
  const head = cells(header);
  return (
    <div key={key} className="overflow-x-auto">
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr>
            {head.map((c, n) => (
              <th
                key={n}
                className="border-b border-[var(--rule)] px-2 py-1.5 text-left font-medium text-[var(--steel)]"
              >
                {inline(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => {
            const parts = cells(row);
            return (
              <tr key={r}>
                {head.map((_, n) => (
                  <td key={n} className="border-b border-[var(--rule)] px-2 py-1.5 align-top">
                    {inline(parts[n] ?? "")}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------------- inline
//
// One pass, one alternation, ordered so that code wins: a `**` inside a
// backtick span is two asterisks somebody meant to see.

const INLINE =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(__[^_\n]+__)|(\*[^*\n]+\*)|(\[[^\]\n]*\]\([^)\s]+\))/g;

function inline(text: string): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;

  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const token = match[0];
    n += 1;

    if (token.startsWith("`")) {
      out.push(
        <code
          key={n}
          className="rounded border border-[var(--line)] bg-[var(--paper-deep)] px-1 py-px text-[12.5px]"
          style={{ fontFamily: "var(--font-mono)" }}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") || token.startsWith("__")) {
      out.push(
        <strong key={n} className="font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*")) {
      out.push(<em key={n}>{token.slice(1, -1)}</em>);
    } else {
      const split = token.indexOf("](");
      const label = token.slice(1, split);
      const url = token.slice(split + 2, -1);
      out.push(link(n, label, url));
    }
    last = at + token.length;
  }

  if (last < text.length) out.push(text.slice(last));
  return out.length === 1 ? out[0] : <Fragment>{out}</Fragment>;
}

/** A link the agent wrote, and therefore one nobody has checked.
 *
 *  Only `http:` and `https:` become anchors — `javascript:` is the reason, and
 *  `mailto:` is left out because a mail client opening unasked is its own
 *  surprise. Everything else renders as the text of the link followed by where
 *  it pointed, which is more use than a dead anchor: the reader can see the
 *  address and decide.
 *
 *  `noopener noreferrer` on every one, and a new tab, so that following a
 *  reference never loses the books somebody had open. */
function link(key: number, label: string, url: string): ReactNode {
  let safe = false;
  try {
    const parsed = new URL(url);
    safe = parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    safe = false;
  }
  if (!safe) return <Fragment key={key}>{label ? `${label} (${url})` : url}</Fragment>;
  return (
    <a
      key={key}
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="underline decoration-[var(--rule)] underline-offset-2 hover:decoration-[var(--ink-soft)]"
    >
      {label || url}
    </a>
  );
}
