import type { DocumentSection, SummaryStudySection } from "@/lib/shared/types";

type Block = { kind: "heading" | "paragraph" | "list" | "table"; lines: string[]; level?: number };

function blocksFrom(text: string): Block[] {
  const blocks: Block[] = [];
  let current: Block | null = null;
  const flush = () => { if (current) blocks.push(current); current = null; };
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (heading) { flush(); blocks.push({ kind: "heading", lines: [heading[2]], level: heading[1].length }); }
    else if (/^\|.+\|$/.test(line)) {
      if (current?.kind !== "table") flush();
      if (!current) current = { kind: "table", lines: [] };
      if (!/^\|[\s:|-]+\|$/.test(line)) current.lines.push(line);
    } else if (bullet) {
      if (current?.kind !== "list") flush();
      if (!current) current = { kind: "list", lines: [] };
      current.lines.push(bullet[1]);
    } else {
      // Source selections retain physical PDF wraps. A wrapped bullet continues
      // its item until a blank line, heading or another item starts a new block.
      if (current?.kind === "list") {
        current.lines[current.lines.length - 1] += ` ${line}`;
        continue;
      }
      if (current?.kind !== "paragraph") flush();
      if (!current) current = { kind: "paragraph", lines: [] };
      current.lines.push(line);
    }
  }
  flush();
  return blocks;
}

function emphasis(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, index) =>
    part.startsWith("**") && part.endsWith("**") ? <strong key={index}>{part.slice(2, -2)}</strong> : part);
}

function ChapterHeading({ title, page, onOpenPage }: { title: string; page?: number; onOpenPage?: (page: number) => void }) {
  return <div className="summary-section-heading">
    <h3>{emphasis(title)}</h3>
    {page && onOpenPage && <button type="button" className="text-link" onClick={() => onOpenPage(page)}>Đọc bài trong PDF · trang {page} ↗</button>}
  </div>;
}

function ReadableBlocks({ text, sections = [], onOpenPage }: {
  text: string; sections?: DocumentSection[]; onOpenPage?: (page: number) => void;
}) {
  return <>{blocksFrom(text).map((block, index) => {
    if (block.kind === "heading") {
      // Only the server-owned lesson heading receives navigation. A page number
      // found in model prose is never promoted into a trusted source link.
      const section = sections.find((item) => block.lines[0] === `${item.title} · trang ${item.startPage}–${item.endPage}`);
      if ((block.level || 2) <= 2) return <ChapterHeading key={index} title={block.lines[0]} page={section?.startPage} onOpenPage={onOpenPage} />;
      return block.level === 3 ? <h4 key={index}>{emphasis(block.lines[0])}</h4> : <h5 key={index}>{emphasis(block.lines[0])}</h5>;
    }
    if (block.kind === "list") return <ul key={index}>{block.lines.map((line, item) => <li key={item}>{emphasis(line)}</li>)}</ul>;
    if (block.kind === "table") {
      const rows = block.lines.map((line) => line.slice(1, -1).split("|").map((cell) => cell.trim()));
      return <div className="summary-table" key={index}><table><thead><tr>{rows[0]?.map((cell, cellIndex) => <th scope="col" key={cellIndex}>{emphasis(cell)}</th>)}</tr></thead>
        <tbody>{rows.slice(1).map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{emphasis(cell)}</td>)}</tr>)}</tbody></table></div>;
    }
    return <p key={index}>{emphasis(block.lines.join(" "))}</p>;
  })}</>;
}

export default function SummaryContent({ text, studySections, sections = [], onOpenPage }: {
  text: string; studySections?: SummaryStudySection[]; sections?: DocumentSection[]; onOpenPage?: (page: number) => void;
}) {
  if (!studySections?.length) return <div className="summary-body"><ReadableBlocks {...{ text, sections, onOpenPage }} /></div>;
  const bySection = new Map(sections.map((section) => [section.id, section]));
  return <div className="summary-body">{studySections.map(({ sectionId, blocks }) => {
    const section = bySection.get(sectionId);
    if (!section || !blocks.length) return null;
    return <section key={sectionId}>
      <ChapterHeading title={`${section.title} · trang ${section.startPage}–${section.endPage}`} page={section.startPage} onOpenPage={onOpenPage} />
      {blocks.map((block, index) => {
        const heading = block.heading && block.heading !== blocks[index - 1]?.heading;
        const pages = [...new Set(block.sources.map(({ page }) => page))]
          .filter((page) => Number.isInteger(page) && page >= section.startPage && page <= section.endPage);
        return <div key={index} className="summary-study-block">
          {heading && <h4>{emphasis(block.heading!)}</h4>}
          <ReadableBlocks text={block.text} />
          {pages.length > 0 && <div className="summary-source-links" aria-label="Nguồn PDF">
            {pages.map((page) => onOpenPage ? <button type="button" className="text-link" key={page}
              onClick={() => onOpenPage(page)} aria-label={`Mở trang ${page} trong PDF`}>Trang {page} ↗</button> :
              <span className="quiet" key={page}>Trang {page}</span>)}
          </div>}
        </div>;
      })}
    </section>;
  })}</div>;
}
