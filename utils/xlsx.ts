import { crc32, deflateRawSync } from 'node:zlib';

/** Text is always stored as text, so nothing from a web page can become a formula. */
export type Cell = string | number | { text: string; link: string };

export interface Sheet {
  /** At most 31 characters, without \ / ? * [ ] : */
  name: string;
  columns: { heading: string; width: number }[];
  rows: Cell[][];
}

const MAX_CELL_LENGTH = 32_000;
/** Excel refuses a file with a longer link address. The text is still shown. */
const MAX_LINK_LENGTH = 2_000;
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const CONTENT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

/** Positions in cellXfs of STYLES. */
const STYLE = { text: 0, heading: 1, link: 2, pass: 3, fail: 4, warn: 5 };
const STATUS_STYLE: Record<string, number> = {
  PASS: STYLE.pass,
  FAIL: STYLE.fail,
  ERROR: STYLE.fail,
  'LOAD FAILED': STYLE.fail,
  'SIGN-IN FAILED': STYLE.fail,
  UNVERIFIED: STYLE.warn,
  'NOT CHECKED': STYLE.warn,
};

const font = (extra: string) => `<font>${extra}<sz val="11"/><name val="Calibri"/></font>`;
const fill = (color: string) => `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/></patternFill></fill>`;
const format = (fontId: number, fillId: number) =>
  `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>`;
const STYLES = `${HEADER}<styleSheet xmlns="${MAIN}">
<fonts count="3">${font('')}${font('<b/>')}<font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="Calibri"/></font></fonts>
<fills count="6"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fill('FFD9E1F2')}${fill('FFC6EFCE')}${fill('FFFFC7CE')}${fill('FFFFEB9C')}</fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="6">${format(0, 0)}${format(1, 2)}${format(2, 0)}${format(1, 3)}${format(1, 4)}${format(1, 5)}</cellXfs>
</styleSheet>`;

/** Builds an Excel workbook in memory. An .xlsx file is a ZIP file with XML files inside. */
export function buildWorkbook(sheets: Sheet[]): Buffer {
  const numbered = sheets.map((sheet, index) => ({ sheet, number: index + 1 }));
  const files: Record<string, string> = {
    '[Content_Types].xml': `${HEADER}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CONTENT}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${CONTENT}.styles+xml"/>${numbered.map(({ number }) => `<Override PartName="/xl/worksheets/sheet${number}.xml" ContentType="${CONTENT}.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `${HEADER}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELATIONS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${HEADER}<workbook xmlns="${MAIN}" xmlns:r="${RELATIONS}"><sheets>${numbered.map(({ sheet, number }) => `<sheet name="${xml(sheet.name)}" sheetId="${number}" r:id="rId${number}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${HEADER}<Relationships xmlns="${PACKAGE}/relationships">${numbered.map(({ number }) => `<Relationship Id="rId${number}" Type="${RELATIONS}/worksheet" Target="worksheets/sheet${number}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${RELATIONS}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  for (const { sheet, number } of numbered) {
    const { content, links } = worksheet(sheet);
    files[`xl/worksheets/sheet${number}.xml`] = content;
    if (links.length > 0) {
      files[`xl/worksheets/_rels/sheet${number}.xml.rels`] = `${HEADER}<Relationships xmlns="${PACKAGE}/relationships">${links.map((link, index) => `<Relationship Id="rId${index + 1}" Type="${RELATIONS}/hyperlink" Target="${xml(link)}" TargetMode="External"/>`).join('')}</Relationships>`;
    }
  }
  return zip(files);
}

function worksheet({ columns, rows }: Sheet): { content: string; links: string[] } {
  /** Every different address once, because the same guide page is on many rows. */
  const links = new Map<string, number>();
  const linkCells: string[] = [];
  const renderCell = (cell: Cell, column: number, row: number, heading: boolean): string => {
    const place = `${columnName(column)}${row}`;
    if (typeof cell === 'number') return `<c r="${place}" s="${STYLE.text}"><v>${cell}</v></c>`;
    const text = typeof cell === 'string' ? cell : cell.text;
    let style = heading ? STYLE.heading : (STATUS_STYLE[text] ?? STYLE.text);
    if (typeof cell !== 'string' && URL.canParse(cell.link) && cell.link.length <= MAX_LINK_LENGTH) {
      const id = links.get(cell.link) ?? links.size + 1;
      links.set(cell.link, id);
      linkCells.push(`<hyperlink ref="${place}" r:id="rId${id}"/>`);
      style = STYLE.link;
    }
    return `<c r="${place}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(text.slice(0, MAX_CELL_LENGTH))}</t></is></c>`;
  };
  const headings = columns.map((column) => column.heading);
  const lines = [headings, ...rows].map(
    (cells, index) =>
      `<row r="${index + 1}">${cells.map((cell, column) => renderCell(cell, column, index + 1, index === 0)).join('')}</row>`,
  );
  const widths = columns.map(({ width }, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`);
  const content = `${HEADER}<worksheet xmlns="${MAIN}" xmlns:r="${RELATIONS}">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${widths.join('')}</cols>
<sheetData>
${lines.join('\n')}
</sheetData>
<autoFilter ref="A1:${columnName(columns.length - 1)}${rows.length + 1}"/>
${linkCells.length === 0 ? '' : `<hyperlinks>${linkCells.join('')}</hyperlinks>`}
</worksheet>`;
  return { content, links: [...links.keys()] };
}

/** Every sheet here has far fewer than 26 columns. */
function columnName(index: number): string {
  return String.fromCharCode(65 + index);
}

/** Also removes the characters that XML does not allow: control characters and half emoji. */
function xml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|\p{Surrogate}/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, content] of Object.entries(files)) {
    const name = Buffer.from(path, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const packed = deflateRawSync(data);

    // The same 26 bytes are in the file's own header and in the directory at the end.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); // ZIP version 2.0
    common.writeUInt16LE(0x0800, 2); // Names are UTF-8
    common.writeUInt16LE(8, 4); // Deflate
    common.writeUInt16LE(0x21, 8); // A fixed valid date, 1 January 1980
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(name.length, 22);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    common.copy(entry, 6);
    entry.writeUInt32LE(offset, 42);
    directory.push(entry, name);

    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), common, name, packed]);
    parts.push(local);
    offset += local.length;
  }
  const count = Object.keys(files).length;
  const entries = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(entries.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, entries, end]);
}
