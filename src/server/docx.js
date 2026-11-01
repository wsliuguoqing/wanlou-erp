'use strict';
/**
 * 零依赖的 Word(.docx) 生成
 * 只做合同需要的排版：标题、段落、两栏信息、明细表格、签字盖章区、A4 页面。
 * 复用 xlsx.js 的 zip 打包（stored 方式），不引入任何第三方包。
 */
const { zipStore, escXml } = require('./xlsx');

const FONT = '宋体';

/** 单个文字片段 */
function run(text, opt = {}) {
  const props = [];
  const font = opt.font || FONT;
  props.push(`<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}"/>`);
  if (opt.bold) props.push('<w:b/>');
  if (opt.underline) props.push('<w:u w:val="single"/>');
  if (opt.color) props.push(`<w:color w:val="${opt.color}"/>`);
  if (opt.size) props.push(`<w:sz w:val="${Math.round(opt.size * 2)}"/><w:szCs w:val="${Math.round(opt.size * 2)}"/>`);
  const lines = String(text ?? '').split('\n');
  const body = lines.map((line, i) =>
    (i ? '<w:br/>' : '') + `<w:t xml:space="preserve">${escXml(line)}</w:t>`).join('');
  return `<w:r><w:rPr>${props.join('')}</w:rPr>${body}</w:r>`;
}

const ALIGN = { left: 'left', center: 'center', right: 'right', both: 'both' };

/** 段落 */
function para(content, opt = {}) {
  const pr = [];
  if (opt.align) pr.push(`<w:jc w:val="${ALIGN[opt.align] || opt.align}"/>`);
  if (opt.indent) pr.push(`<w:ind w:firstLineChars="200" w:firstLine="0"/>`);
  if (opt.spaceBefore || opt.spaceAfter) {
    pr.push(`<w:spacing w:before="${opt.spaceBefore || 0}" w:after="${opt.spaceAfter || 0}"/>`);
  }
  if (opt.lineHeight) pr.push(`<w:spacing w:line="${Math.round(opt.lineHeight * 240)}" w:lineRule="auto"/>`);
  const runs = Array.isArray(content)
    ? content.map(c => (typeof c === 'string' ? run(c, opt) : run(c.text, { ...opt, ...c }))).join('')
    : run(content, opt);
  return `<w:p><w:pPr>${pr.join('')}</w:pPr>${runs}</w:p>`;
}

const BORDER = `<w:tblBorders>
  <w:top w:val="single" w:sz="6" w:color="666666"/>
  <w:left w:val="single" w:sz="6" w:color="666666"/>
  <w:bottom w:val="single" w:sz="6" w:color="666666"/>
  <w:right w:val="single" w:sz="6" w:color="666666"/>
  <w:insideH w:val="single" w:sz="6" w:color="666666"/>
  <w:insideV w:val="single" w:sz="6" w:color="666666"/>
</w:tblBorders>`;

/**
 * 表格
 * rows: [[{ text, bold, align, size, width }]]
 * widths: 每列宽度（twips），合计不超过 9638（A4 去掉页边距）
 */
function table(rows, opt = {}) {
  const widths = opt.widths || [];
  const total = widths.reduce((s, w) => s + w, 0) || 9000;
  const grid = widths.map(w => `<w:gridCol w:w="${w}"/>`).join('');
  const body = rows.map(row => {
    const cells = row.map((cell, i) => {
      const c = typeof cell === 'string' ? { text: cell } : (cell || {});
      const w = c.width || widths[i] || Math.round(total / row.length);
      const shade = c.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${c.shade}"/>` : '';
      return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${shade}<w:vAlign w:val="center"/></w:tcPr>`
        + para(c.text === undefined ? '' : String(c.text), {
          align: c.align || 'left', bold: c.bold, size: c.size || opt.size || 10.5,
          spaceBefore: 40, spaceAfter: 40
        }) + '</w:tc>';
    }).join('');
    return `<w:tr>${cells}</w:tr>`;
  }).join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="${total}" w:type="dxa"/>${BORDER}<w:tblLayout w:type="fixed"/></w:tblPr>`
    + `<w:tblGrid>${grid}</w:tblGrid>${body}</w:tbl>`;
}

/** 分隔线 */
function hr() {
  return `<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:color="BBBBBB"/></w:pBdr></w:pPr></w:p>`;
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const DOC_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults>
  <w:rPrDefault><w:rPr>
    <w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}" w:eastAsia="${FONT}"/>
    <w:sz w:val="21"/><w:szCs w:val="21"/>
  </w:rPr></w:rPrDefault>
  <w:pPrDefault><w:pPr><w:spacing w:after="60"/></w:pPr></w:pPrDefault>
</w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal">
  <w:name w:val="Normal"/><w:qFormat/>
</w:style>
</w:styles>`;

/**
 * 生成 docx
 * @param {string[]} bodyParts para()/table() 返回的 XML 片段数组
 */
function buildDocx(bodyParts) {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
${bodyParts.join('\n')}
<w:sectPr>
  <w:pgSz w:w="11906" w:h="16838"/>
  <w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="851" w:footer="992" w:gutter="0"/>
  <w:cols w:space="425"/>
  <w:docGrid w:linePitch="312"/>
</w:sectPr>
</w:body>
</w:document>`;

  return zipStore([
    { name: '[Content_Types].xml', data: CONTENT_TYPES },
    { name: '_rels/.rels', data: ROOT_RELS },
    { name: 'word/document.xml', data: document },
    { name: 'word/_rels/document.xml.rels', data: DOC_RELS },
    { name: 'word/styles.xml', data: STYLES }
  ]);
}

module.exports = { buildDocx, para, table, run, hr };
