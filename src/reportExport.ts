import { marked, type Token } from "marked";

// Only send text and formatting to the document engines. Embedded HTML, remote
// images and Markdown destinations never turn into active content or fetches.
type Run = { text: string; bold?: boolean; italics?: boolean };
type Paragraph = { runs: Run[]; heading?: number; code?: boolean; quote?: boolean };
type Block = Paragraph | { rows: Run[][][] };

function inline(tokens: Token[] = [], style: Omit<Run, "text"> = {}): Run[] {
  return tokens.flatMap((t): Run[] => {
    if (t.type === "br") return [{ text: "\n" }];
    if (t.type === "strong") return inline(t.tokens, { ...style, bold: true });
    if (t.type === "em") return inline(t.tokens, { ...style, italics: true });
    if ("tokens" in t && t.tokens) return inline(t.tokens, style);
    return [{ ...style, text: "text" in t ? t.text : t.raw }];
  });
}

function blocks(tokens: Token[] = []): Block[] {
  return tokens.flatMap((t): Block[] => {
    switch (t.type) {
      case "def": case "space": return [];
      case "heading": return [{ heading: t.depth, runs: inline(t.tokens) }];
      case "paragraph": return [{ runs: inline(t.tokens) }];
      case "code": return [{ code: true, runs: [{ text: t.text }] }];
      case "blockquote": return blocks(t.tokens).map(b => ({ ...b, quote: true }));
      case "list": return t.items.map((item: { text: string }, i: number) => ({
        runs: [{ text: t.ordered ? (Number(t.start) + i) + ". " : "• " }, ...inline(marked.Lexer.lexInline(item.text))],
      }));
      case "table": return [{ rows: [t.header, ...t.rows].map(row =>
        row.map((cell: { tokens: Token[] }) => inline(cell.tokens))) }];
      case "hr": return [{ runs: [{ text: "────────────" }] }];
      default: return [{ runs: [{ text: t.raw }] }];
    }
  });
}

async function pdfReport(items: Block[]) {
  const [{ default: pdf }, { default: fonts }] = await Promise.all([
    import("pdfmake/build/pdfmake.js"), import("pdfmake/build/vfs_fonts.js"),
  ]);
  pdf.addVirtualFileSystem(fonts);
  const content = items.map(b => {
    if ("rows" in b) return {
      table: { headerRows: 1, widths: b.rows[0].map(() => "*"), body: b.rows.map((row, i) =>
        row.map(text => ({ text, bold: !i, fillColor: !i ? "#E3EBF8" : "#FFFFFF" }))) },
      layout: "lightHorizontalLines", margin: [0, 5, 0, 12],
    };
    const size = b.heading ? [23, 16, 13][b.heading - 1] || 11 : b.code ? 9 : 11;
    return { text: b.runs, fontSize: size, color: b.heading ? "#234681" : "#283346", bold: !!b.heading,
      italics: !!b.quote, margin: [b.quote || b.code ? 14 : 0, b.heading ? 8 : 0, 0, 8] };
  });
  return pdf.createPdf({
    content, pageMargins: [52, 50, 52, 54], defaultStyle: { lineHeight: 1.22 },
    footer: (page: number, count: number) => ({
      text: page + " / " + count, alignment: "right", fontSize: 9, color: "#64748B", margin: [0, 12, 52, 0],
    }),
  }).getBase64();
}

async function wordReport(items: Block[]) {
  const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, HeadingLevel, WidthType } = await import("docx");
  const headings = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
  const paragraph = (b: Paragraph, header = false) => new Paragraph({
    heading: b.heading ? headings[Math.min(b.heading, 3) - 1] : undefined,
    indent: b.quote || b.code ? { left: 250 } : undefined,
    spacing: { before: b.heading ? 160 : 40, after: 120 },
    children: b.runs.flatMap(run => run.text.split("\n").map((text, i) => new TextRun({
      text, break: i ? 1 : undefined, bold: header || !!b.heading || run.bold, italics: b.quote || run.italics,
      font: b.code ? "Consolas" : "Calibri", color: b.heading ? "234681" : "283346",
    }))),
  });
  const children = items.map(b => "rows" in b ? new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: b.rows.map((row, i) => new TableRow({ tableHeader: !i, children: row.map(runs =>
      new TableCell({ shading: i ? undefined : { fill: "E3EBF8" }, children: [paragraph({ runs }, !i)] })) })),
  }) : paragraph(b));
  return Packer.toBase64String(new Document({ sections: [{ children }] }));
}

export async function exportReport(format: "pdf" | "docx", source: string, markdown: boolean) {
  if (source.length > 200_000) throw Error("For larger reports, save the source text.");
  const text = source.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
  const items = markdown ? blocks(marked.lexer(text)) : [{ runs: [{ text }] }];
  return format === "pdf" ? pdfReport(items) : wordReport(items);
}
