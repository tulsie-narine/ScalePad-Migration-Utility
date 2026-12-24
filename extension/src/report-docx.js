// Executive Report Studio: a small, dependency-free Word (.docx) writer.
// Builds WordprocessingML by hand: styles, numbering, a branded header and footer, images,
// tables and native Word charts (each with its own embedded workbook, so "Edit Data" works in Word).
// Runs in the side panel and in Node (for tests); it only touches bytes, never the network.
(function (root) {
  'use strict';

  // ---------- zip (stored, no compression: Word opens it and the files stay small enough) ----------
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  const utf8 = (s) => new TextEncoder().encode(s);

  function zip(files) {
    // files: [{ name, data: Uint8Array|string }]
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const chunks = [];
    const central = [];
    let offset = 0;
    for (const f of files) {
      const name = utf8(f.name);
      const data = typeof f.data === 'string' ? utf8(f.data) : f.data;
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // UTF-8 names
      local.setUint16(8, 0, true);
      local.setUint16(10, dosTime, true);
      local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      local.setUint16(28, 0, true);
      chunks.push(new Uint8Array(local.buffer), name, data);
      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true);
      cen.setUint16(4, 20, true);
      cen.setUint16(6, 20, true);
      cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, 0, true);
      cen.setUint16(12, dosTime, true);
      cen.setUint16(14, dosDate, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, data.length, true);
      cen.setUint32(24, data.length, true);
      cen.setUint16(28, name.length, true);
      cen.setUint32(42, offset, true);
      central.push(new Uint8Array(cen.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const cenSize = central.reduce((n, c) => n + c.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, cenSize, true);
    end.setUint32(16, offset, true);
    const all = [...chunks, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
    let p = 0;
    for (const c of all) { out.set(c, p); p += c.length; }
    return out;
  }

  // ---------- helpers ----------
  const esc = (s) => String(s == null ? '' : s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const hex = (c, fallback) => {
    const m = String(c || '').trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(m)) return m.toUpperCase();
    if (/^[0-9a-f]{3}$/i.test(m)) return m.split('').map((x) => x + x).join('').toUpperCase();
    return fallback;
  };
  const rgb = (h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  const toHex = (a) => a.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase();
  const mix = (h, other, f) => { const a = rgb(h); const b = rgb(other); return toHex(a.map((v, i) => v + (b[i] - v) * f)); };
  const tint = (h, f) => mix(h, 'FFFFFF', f); // f = how far toward white
  const shade = (h, f) => mix(h, '000000', f);
  const luminance = (h) => {
    const [r, g, b] = rgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const onColor = (h) => (luminance(h) > 0.45 ? '1F2937' : 'FFFFFF');

  const NS_W = 'xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" mc:Ignorable="w14 wps"';
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const EMU_PER_TWIP = 635;

  const PAGES = {
    letter: { w: 12240, h: 15840 },
    a4: { w: 11906, h: 16838 },
  };

  // ---------- document ----------
  function createDocument(opts = {}) {
    const page = PAGES[opts.page] || PAGES.letter;
    const margin = { top: 1300, bottom: 1200, left: 1080, right: 1080, header: 560, footer: 520, ...(opts.margin || {}) };
    const contentW = page.w - margin.left - margin.right;
    const fonts = { head: opts.fonts?.head || 'Calibri', body: opts.fonts?.body || 'Calibri' };
    const primary = hex(opts.colors?.primary, '0A1C2B');
    const accent = hex(opts.colors?.accent, '489D7E');
    const text = hex(opts.colors?.text, '1F2937');
    const muted = hex(opts.colors?.muted, '6B7280');
    const palette = {
      primary, accent, text, muted,
      onPrimary: onColor(primary), onAccent: onColor(accent),
      light: tint(primary, 0.93), lighter: tint(primary, 0.965), rule: 'D9DEE5', band: 'F4F6F8',
      success: '2E7D5B', warning: 'B7791F', danger: 'B42318', info: shade(primary, 0) ,
    };
    // Chart series colours: brand first, then steady companions that print well.
    const series = [primary, accent, tint(primary, 0.45), tint(accent, 0.45), '7E8081', 'EBA900', '3F96B4', 'BB4A26', tint(primary, 0.7), tint(accent, 0.7)];

    const rels = []; // document rels beyond the fixed ones
    const files = []; // extra parts
    const contentOverrides = [];
    let relN = 20;
    let docPrN = 1;
    let chartN = 0;
    let imageN = 0;
    const numInstances = []; // { numId, abstractId, restart }
    let nextNumId = 3;
    const body = [];

    const addRel = (type, target, external) => {
      const id = 'rId' + (++relN);
      rels.push({ id, type, target, external });
      return id;
    };

    // ----- runs and paragraphs -----
    function run(t, o = {}) {
      if (t == null || t === '') return '';
      const pr = [];
      if (o.font) pr.push(`<w:rFonts w:ascii="${esc(o.font)}" w:hAnsi="${esc(o.font)}" w:cs="${esc(o.font)}"/>`);
      else if (o.head) pr.push(`<w:rFonts w:ascii="${esc(fonts.head)}" w:hAnsi="${esc(fonts.head)}" w:cs="${esc(fonts.head)}"/>`);
      if (o.bold) pr.push('<w:b/><w:bCs/>');
      if (o.italic) pr.push('<w:i/><w:iCs/>');
      if (o.caps) pr.push('<w:caps/>');
      if (o.strike) pr.push('<w:strike/>');
      if (o.color) pr.push(`<w:color w:val="${hex(o.color, text)}"/>`);
      if (o.spacing) pr.push(`<w:spacing w:val="${o.spacing}"/>`);
      if (o.size) pr.push(`<w:sz w:val="${Math.round(o.size * 2)}"/><w:szCs w:val="${Math.round(o.size * 2)}"/>`);
      if (o.underline) pr.push('<w:u w:val="single"/>');
      if (o.highlight) pr.push(`<w:shd w:val="clear" w:color="auto" w:fill="${hex(o.highlight, 'FFFFFF')}"/>`);
      if (o.style) pr.unshift(`<w:rStyle w:val="${o.style}"/>`);
      const parts = String(t).split('\n');
      const inner = parts.map((s, i) => (i ? '<w:br/>' : '') + `<w:t xml:space="preserve">${esc(s)}</w:t>`).join('');
      return `<w:r>${pr.length ? '<w:rPr>' + pr.join('') + '</w:rPr>' : ''}${inner}</w:r>`;
    }
    function link(url, t, o = {}) {
      const safe = /^(https?:|mailto:)/i.test(String(url || '')) ? url : null;
      if (!safe) return run(t, o);
      const id = addRel(REL + '/hyperlink', safe, true);
      return `<w:hyperlink r:id="${id}" w:history="1">${run(t, { ...o, color: o.color || accent, underline: true })}</w:hyperlink>`;
    }
    function pPr(o = {}) {
      const pr = [];
      if (o.style) pr.push(`<w:pStyle w:val="${o.style}"/>`);
      if (o.keepNext) pr.push('<w:keepNext/>');
      if (o.keepLines) pr.push('<w:keepLines/>');
      if (o.pageBreakBefore) pr.push('<w:pageBreakBefore/>');
      if (o.numId) pr.push(`<w:numPr><w:ilvl w:val="${o.ilvl || 0}"/><w:numId w:val="${o.numId}"/></w:numPr>`);
      if (o.border) {
        const b = o.border;
        const side = (k) => (b[k] ? `<w:${k} w:val="single" w:sz="${b[k].sz || 8}" w:space="${b[k].space ?? 4}" w:color="${hex(b[k].color, accent)}"/>` : '');
        pr.push(`<w:pBdr>${side('top')}${side('left')}${side('bottom')}${side('right')}</w:pBdr>`);
      }
      if (o.fill) pr.push(`<w:shd w:val="clear" w:color="auto" w:fill="${hex(o.fill, 'FFFFFF')}"/>`);
      if (o.tabs) pr.push('<w:tabs>' + o.tabs.map((t) => `<w:tab w:val="${t.align || 'left'}" w:pos="${t.pos}"/>`).join('') + '</w:tabs>');
      if (o.before != null || o.after != null || o.line != null) {
        pr.push(`<w:spacing${o.before != null ? ` w:before="${o.before}"` : ''}${o.after != null ? ` w:after="${o.after}"` : ''}${o.line != null ? ` w:line="${o.line}" w:lineRule="auto"` : ''}/>`);
      }
      if (o.indent) pr.push(`<w:ind w:left="${o.indent.left || 0}"${o.indent.right ? ` w:right="${o.indent.right}"` : ''}${o.indent.hanging ? ` w:hanging="${o.indent.hanging}"` : ''}/>`);
      if (o.align) pr.push(`<w:jc w:val="${o.align === 'right' ? 'right' : o.align === 'center' ? 'center' : o.align === 'both' ? 'both' : 'left'}"/>`);
      if (o.rpr) pr.push('<w:rPr>' + o.rpr + '</w:rPr>');
      return pr.length ? '<w:pPr>' + pr.join('') + '</w:pPr>' : '';
    }
    function para(content, o = {}) {
      const inner = Array.isArray(content) ? content.join('') : typeof content === 'string' && !content.startsWith('<w:') ? run(content, o.run || {}) : (content || '');
      return `<w:p>${pPr(o)}${inner}</w:p>`;
    }
    const tab = () => '<w:r><w:tab/></w:r>';
    const pageBreak = () => '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    const field = (instr, placeholder, o = {}) => `<w:fldSimple w:instr=" ${instr} ">${run(placeholder || '1', o)}</w:fldSimple>`;

    // ----- lists -----
    function newList(ordered) {
      if (!ordered) return 1;
      const numId = nextNumId++;
      numInstances.push({ numId, abstractId: 2 });
      return numId;
    }

    // ----- tables -----
    // columns: [{ w: share, align }]; rows: [[cell]]; cell: string | { c: xml|string, fill, align, bold, color, span, vAlign, size }
    function table(spec) {
      const cols = spec.columns;
      const total = cols.reduce((n, c) => n + (c.w || 1), 0);
      const width = spec.width || contentW;
      const widths = cols.map((c) => Math.round(((c.w || 1) / total) * width));
      const fontSize = spec.size || 9;
      const borderColor = spec.borderColor || palette.rule;
      const borders = spec.borders === 'none'
        ? '<w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders>'
        : spec.borders === 'rule'
          ? `<w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/><w:right w:val="nil"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/><w:insideV w:val="nil"/></w:tblBorders>`
          : spec.borders === 'gap'
          ? `<w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="single" w:sz="${spec.gap || 48}" w:space="0" w:color="FFFFFF"/><w:insideV w:val="single" w:sz="${spec.gap || 48}" w:space="0" w:color="FFFFFF"/></w:tblBorders>`
          : `<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/><w:left w:val="nil"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/><w:right w:val="nil"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/><w:insideV w:val="nil"/></w:tblBorders>`;
      const mar = spec.cellMargin || { top: 70, bottom: 70, left: 100, right: 100 };
      const out = [];
      out.push(`<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/>${spec.indent ? `<w:tblInd w:w="${spec.indent}" w:type="dxa"/>` : ''}${borders}<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="${mar.top}" w:type="dxa"/><w:left w:w="${mar.left}" w:type="dxa"/><w:bottom w:w="${mar.bottom}" w:type="dxa"/><w:right w:w="${mar.right}" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>`);
      out.push('<w:tblGrid>' + widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('') + '</w:tblGrid>');
      const renderRow = (cells, rowOpts) => {
        let ci = 0;
        const tcs = cells.map((cell) => {
          const c = cell && typeof cell === 'object' && !Array.isArray(cell) ? cell : { c: cell };
          const span = c.span || 1;
          const w = widths.slice(ci, ci + span).reduce((n, x) => n + x, 0);
          const align = c.align || cols[ci]?.align || 'left';
          ci += span;
          const fill = c.fill || rowOpts.fill;
          const color = c.color || rowOpts.color;
          const tcPr = `<w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ''}${c.borderLeft ? `<w:tcBorders><w:left w:val="single" w:sz="${c.borderLeft.sz || 24}" w:space="0" w:color="${hex(c.borderLeft.color, accent)}"/></w:tcBorders>` : ''}${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${hex(fill, 'FFFFFF')}"/>` : ''}${c.margin ? `<w:tcMar><w:top w:w="${c.margin}" w:type="dxa"/><w:left w:w="${c.margin}" w:type="dxa"/><w:bottom w:w="${c.margin}" w:type="dxa"/><w:right w:w="${c.margin}" w:type="dxa"/></w:tcMar>` : ''}<w:vAlign w:val="${c.vAlign || rowOpts.vAlign || 'center'}"/></w:tcPr>`;
          let inner;
          if (typeof c.c === 'string' && c.c.startsWith('<w:')) inner = c.c;
          else if (Array.isArray(c.c)) inner = c.c.join('');
          else inner = para(run(c.c == null ? '' : String(c.c), { bold: c.bold || rowOpts.bold, color, size: c.size || rowOpts.size || fontSize, caps: rowOpts.caps, spacing: rowOpts.caps ? 6 : 0 }), { align, after: 0, before: 0, line: 252 });
          if (!/<w:p[ >]/.test(inner) && !/<w:tbl>/.test(inner)) inner = para(inner, { align, after: 0, before: 0 });
          if (/<w:tbl>/.test(inner) && !/<\/w:p>\s*$/.test(inner)) inner += para('', { after: 0, before: 0, line: 120 });
          return `<w:tc>${tcPr}${inner}</w:tc>`;
        });
        const trPr = [];
        if (rowOpts.header) trPr.push('<w:tblHeader/>');
        if (!spec.allowSplit) trPr.push('<w:cantSplit/>');
        if (rowOpts.height) trPr.push(`<w:trHeight w:val="${rowOpts.height}" w:hRule="${rowOpts.heightRule || 'atLeast'}"/>`);
        return `<w:tr><w:trPr>${trPr.join('')}</w:trPr>${tcs.join('')}</w:tr>`;
      };
      if (spec.header) {
        const light = spec.headerStyle === 'light';
        out.push(renderRow(spec.header, { header: true, fill: light ? null : spec.headerFill || primary, color: light ? muted : spec.headerColor || palette.onPrimary, bold: true, size: Math.max(7, fontSize - 1.5), caps: spec.headerCaps !== false }));
      }
      spec.rows.forEach((r, i) => {
        const rh = spec.rowHeights?.[i];
        const rowOpts = { fill: spec.banded !== false && i % 2 === 1 ? palette.band : null, height: rh ? rh[0] : spec.rowHeight, heightRule: rh ? rh[1] : spec.rowHeightRule, vAlign: spec.vAlign };
        if (r && r.__group) out.push(renderRow([{ c: r.label, span: cols.length, bold: true, fill: palette.light, color: primary }], { size: fontSize }));
        else out.push(renderRow(r, rowOpts));
      });
      out.push('</w:tbl>');
      return out.join('') + (spec.noTrailing ? '' : para('', { after: spec.after ?? 160, before: 0, line: 160 }));
    }

    // ----- images -----
    // img: { bytes: Uint8Array, type: 'png'|'jpeg', width, height } (pixels)
    function imageXml(img, maxW, maxH, target) {
      if (!img || !img.bytes) return '';
      const n = ++imageN;
      const ext = img.type === 'jpeg' ? 'jpeg' : 'png';
      const name = `media/image${n}.${ext}`;
      files.push({ name: 'word/' + name, data: img.bytes });
      const id = target ? target.addRel(REL + '/image', name) : addRel(REL + '/image', name);
      const ratio = img.width && img.height ? img.width / img.height : 3;
      let w = maxW;
      let hgt = w / ratio;
      if (hgt > maxH) { hgt = maxH; w = hgt * ratio; }
      const cx = Math.round(w * EMU_PER_TWIP);
      const cy = Math.round(hgt * EMU_PER_TWIP);
      const pid = docPrN++;
      return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${pid}" name="Picture ${pid}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${pid}" name="image${n}.${ext}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    }

    // ----- charts -----
    const colLetter = (i) => String.fromCharCode(65 + i);
    function chartWorkbook(categories, seriesList) {
      const rows = [];
      const cell = (ref, v) => (typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`);
      rows.push(`<row r="1">${cell('A1', ' ')}${seriesList.map((s, i) => cell(colLetter(i + 1) + '1', s.name || 'Series ' + (i + 1))).join('')}</row>`);
      categories.forEach((c, r) => {
        rows.push(`<row r="${r + 2}">${cell('A' + (r + 2), String(c))}${seriesList.map((s, i) => cell(colLetter(i + 1) + (r + 2), Number(s.values[r]) || 0)).join('')}</row>`);
      });
      return zip([
        { name: '[Content_Types].xml', data: XML + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
        { name: '_rels/.rels', data: XML + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
        { name: 'xl/workbook.xml', data: XML + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>` },
        { name: 'xl/_rels/workbook.xml.rels', data: XML + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
        { name: 'xl/worksheets/sheet1.xml', data: XML + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.join('')}</sheetData></worksheet>` },
      ]);
    }
    const txPr = (sz, color, bold) => `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}" b="${bold ? 1 : 0}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="${esc(fonts.body)}"/><a:cs typeface="${esc(fonts.body)}"/></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;
    const solid = (c) => `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`;

    // spec: { type: 'bar'|'column'|'stacked'|'doughnut'|'line', categories, series: [{ name, values, color }], title, money, percent, height (twips), width (twips), showValues, legend }
    function chart(spec) {
      const categories = (spec.categories || []).map((c) => String(c));
      const seriesList = (spec.series || []).filter((s) => s && Array.isArray(s.values));
      if (!categories.length || !seriesList.length) return '';
      const n = ++chartN;
      const xlsxName = `embeddings/Microsoft_Excel_Worksheet${n}.xlsx`;
      files.push({ name: 'word/' + xlsxName, data: chartWorkbook(categories, seriesList) });
      const fmt = spec.numFmt || (spec.percent ? '0"%"' : spec.money ? (spec.currencySymbol || '$') + '#,##0' : '#,##0');
      const strCache = (vals) => `<c:strCache><c:ptCount val="${vals.length}"/>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join('')}</c:strCache>`;
      const numCache = (vals) => `<c:numCache><c:formatCode>${esc(fmt)}</c:formatCode><c:ptCount val="${vals.length}"/>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${Number(v) || 0}</c:v></c:pt>`).join('')}</c:numCache>`;
      const last = categories.length + 1;
      const catRef = `<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$${last}</c:f>${strCache(categories)}</c:strRef></c:cat>`;
      const valRef = (i, s) => `<c:val><c:numRef><c:f>Sheet1!$${colLetter(i + 1)}$2:$${colLetter(i + 1)}$${last}</c:f>${numCache(s.values.slice(0, categories.length))}</c:numRef></c:val>`;
      const txRef = (i, s) => `<c:tx><c:strRef><c:f>Sheet1!$${colLetter(i + 1)}$1</c:f>${strCache([s.name || 'Series ' + (i + 1)])}</c:strRef></c:tx>`;
      const labels = (show, pos) => (show
        ? `<c:dLbls><c:numFmt formatCode="${esc(fmt)}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${txPr(800, text, true)}${pos ? `<c:dLblPos val="${pos}"/>` : ''}<c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>`
        : '');
      const axes = (horizontal) => {
        const gridColor = 'E5E7EB';
        const cat = `<c:catAx><c:axId val="500000001"/><c:scaling><c:orientation val="${horizontal ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? 'l' : 'b'}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln w="9525">${solid('BFC5CD')}</a:ln></c:spPr>${txPr(800, muted)}<c:crossAx val="500000002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`;
        const val = `<c:valAx><c:axId val="500000002"/><c:scaling><c:orientation val="minMax"/>${spec.max != null ? `<c:max val="${spec.max}"/>` : ''}<c:min val="0"/></c:scaling><c:delete val="${spec.hideValueAxis ? 1 : 0}"/><c:axPos val="${horizontal ? 'b' : 'l'}"/><c:majorGridlines><c:spPr><a:ln w="6350">${solid(gridColor)}</a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="${esc(fmt)}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${txPr(800, muted)}<c:crossAx val="500000001"/><c:crosses val="${horizontal ? 'autoZero' : 'autoZero'}"/><c:crossBetween val="between"/></c:valAx>`;
        return cat + val;
      };
      let plot;
      const type = spec.type || 'column';
      if (type === 'doughnut' || type === 'pie') {
        const s = seriesList[0];
        const colors = spec.colors || categories.map((_, i) => series[i % series.length]);
        const dpts = categories.map((_, i) => `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/><c:spPr>${solid(hex(colors[i], series[i % series.length]))}<a:ln w="19050">${solid('FFFFFF')}</a:ln></c:spPr></c:dPt>`).join('');
        const dl = `<c:dLbls><c:numFmt formatCode="0%" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${txPr(800, 'FFFFFF', true)}<c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="${spec.showValues === false ? 0 : 1}"/><c:showBubbleSize val="0"/><c:showLeaderLines val="0"/></c:dLbls>`;
        const ser = `<c:ser><c:idx val="0"/><c:order val="0"/>${txRef(0, s)}${dpts}${dl}${catRef}${valRef(0, s)}</c:ser>`;
        plot = type === 'pie'
          ? `<c:pieChart><c:varyColors val="1"/>${ser}<c:firstSliceAng val="0"/></c:pieChart>`
          : `<c:doughnutChart><c:varyColors val="1"/>${ser}<c:firstSliceAng val="0"/><c:holeSize val="${spec.holeSize || 58}"/></c:doughnutChart>`;
      } else if (type === 'line') {
        const sers = seriesList.map((s, i) => {
          const c = hex(s.color, series[i % series.length]);
          return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${txRef(i, s)}<c:spPr><a:ln w="28575" cap="rnd">${solid(c)}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="5"/><c:spPr>${solid(c)}<a:ln w="9525">${solid('FFFFFF')}</a:ln></c:spPr></c:marker>${catRef}${valRef(i, s)}<c:smooth val="0"/></c:ser>`;
        }).join('');
        plot = `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${sers}<c:marker val="1"/><c:axId val="500000001"/><c:axId val="500000002"/></c:lineChart>${axes(false)}`;
      } else {
        const horizontal = type === 'bar' || type === 'stackedBar';
        const stacked = type === 'stacked' || type === 'stackedBar';
        const single = seriesList.length === 1 && spec.varyColors;
        const sers = seriesList.map((s, i) => {
          const c = hex(s.color, series[i % series.length]);
          const dpts = single ? categories.map((_, k) => `<c:dPt><c:idx val="${k}"/><c:invertIfNegative val="0"/><c:bubble3D val="0"/><c:spPr>${solid(hex((spec.colors || [])[k], series[k % series.length]))}</c:spPr></c:dPt>`).join('') : '';
          return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${txRef(i, s)}<c:spPr>${solid(c)}</c:spPr><c:invertIfNegative val="0"/>${dpts}${labels(spec.showValues && !stacked, horizontal ? 'outEnd' : 'outEnd')}${catRef}${valRef(i, s)}</c:ser>`;
        }).join('');
        plot = `<c:barChart><c:barDir val="${horizontal ? 'bar' : 'col'}"/><c:grouping val="${stacked ? 'stacked' : 'clustered'}"/><c:varyColors val="0"/>${sers}<c:gapWidth val="${spec.gap || 70}"/>${stacked ? '<c:overlap val="100"/>' : '<c:overlap val="-10"/>'}<c:axId val="500000001"/><c:axId val="500000002"/></c:barChart>${axes(horizontal)}`;
      }
      const showLegend = spec.legend !== false && (seriesList.length > 1 || type === 'doughnut' || type === 'pie');
      const legendPos = spec.legendPos || (type === 'doughnut' || type === 'pie' ? 'r' : 'b');
      const title = spec.title
        ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1000" b="1"><a:solidFill><a:srgbClr val="${text}"/></a:solidFill><a:latin typeface="${esc(fonts.head)}"/></a:defRPr></a:pPr><a:r><a:rPr lang="en-US" sz="1000" b="1"><a:solidFill><a:srgbClr val="${text}"/></a:solidFill><a:latin typeface="${esc(fonts.head)}"/></a:rPr><a:t>${esc(spec.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>`
        : '<c:autoTitleDeleted val="1"/>';
      const xml = XML + `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}"><c:date1904 val="0"/><c:lang val="en-US"/><c:roundedCorners val="0"/><c:chart>${title}<c:plotArea><c:layout/>${plot}<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr></c:plotArea>${showLegend ? `<c:legend><c:legendPos val="${legendPos}"/><c:overlay val="0"/>${txPr(800, text)}</c:legend>` : ''}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${txPr(800, text)}<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;
      files.push({ name: `word/charts/chart${n}.xml`, data: xml });
      files.push({ name: `word/charts/_rels/chart${n}.xml.rels`, data: XML + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/package" Target="../${xlsxName}"/></Relationships>` });
      contentOverrides.push(`<Override PartName="/word/charts/chart${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
      const id = addRel(REL + '/chart', `charts/chart${n}.xml`);
      const w = spec.width || contentW;
      const hgt = spec.height || 3600;
      const pid = docPrN++;
      return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${Math.round(w * EMU_PER_TWIP)}" cy="${Math.round(hgt * EMU_PER_TWIP)}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${pid}" name="Chart ${pid}"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${id}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    }

    // ----- page-anchored colour panel, behind text (twips from the page's top-left corner) -----
    function panel({ x = 0, y = 0, w = page.w, h = 2000, color = primary }) {
      const pid = docPrN++;
      const cx = Math.round(w * EMU_PER_TWIP); const cy = Math.round(h * EMU_PER_TWIP);
      return `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${pid}" behindDoc="1" locked="1" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${Math.round(x * EMU_PER_TWIP)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${Math.round(y * EMU_PER_TWIP)}</wp:posOffset></wp:positionV><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="${pid}" name="Panel ${pid}"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${hex(color, primary)}"/></a:solidFill><a:ln><a:noFill/></a:ln></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
    }
    // A small coloured label, e.g. ON TRACK.
    const pill = (t, color) => run('\u00A0' + String(t).toUpperCase() + '\u00A0', { highlight: color, color: onColor(hex(color, primary)), bold: true, size: 7, spacing: 8 });

    // ----- header and footer parts -----
    function part(kind, inner, partRels) {
      const tag = kind === 'header' ? 'w:hdr' : 'w:ftr';
      return XML + `<${tag} ${NS_W}>${inner}</${tag}>`;
    }
    function partRelsTarget() {
      const list = [];
      let k = 0;
      return { list, addRel: (type, target) => { const id = 'rIdH' + (++k); list.push({ id, type, target }); return id; } };
    }

    // ----- styles -----
    function stylesXml() {
      const f = (name) => `<w:rFonts w:ascii="${esc(name)}" w:hAnsi="${esc(name)}" w:eastAsia="${esc(name)}" w:cs="${esc(name)}"/>`;
      const st = (id, name, ppr, rpr, extra = '') => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>${extra}<w:qFormat/>${ppr ? '<w:pPr>' + ppr + '</w:pPr>' : ''}${rpr ? '<w:rPr>' + rpr + '</w:rPr>' : ''}</w:style>`;
      return XML + `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr>${f(fonts.body)}<w:color w:val="${text}"/><w:sz w:val="20"/><w:szCs w:val="20"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr><w:widowControl/></w:pPr></w:style>
${st('Title', 'Title', '<w:spacing w:after="120" w:line="240" w:lineRule="auto"/>', `${f(fonts.head)}<w:b/><w:color w:val="${palette.onPrimary}"/><w:sz w:val="64"/><w:szCs w:val="64"/>`)}
${st('Subtitle', 'Subtitle', '<w:spacing w:after="80"/>', `${f(fonts.head)}<w:color w:val="${palette.onPrimary}"/><w:sz w:val="32"/><w:szCs w:val="32"/>`)}
${st('Heading1', 'heading 1', '<w:keepNext/><w:keepLines/><w:spacing w:before="0" w:after="80" w:line="240" w:lineRule="auto"/><w:outlineLvl w:val="0"/>', `${f(fonts.head)}<w:b/><w:color w:val="${primary}"/><w:sz w:val="44"/><w:szCs w:val="44"/>`)}
${st('Heading2', 'heading 2', `<w:keepNext/><w:keepLines/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="3" w:color="${palette.rule}"/></w:pBdr><w:spacing w:before="320" w:after="140"/><w:outlineLvl w:val="1"/>`, `${f(fonts.head)}<w:b/><w:color w:val="${primary}"/><w:sz w:val="28"/><w:szCs w:val="28"/>`)}
${st('Heading3', 'heading 3', '<w:keepNext/><w:keepLines/><w:spacing w:before="220" w:after="80"/><w:outlineLvl w:val="2"/>', `${f(fonts.head)}<w:b/><w:color w:val="${text}"/><w:sz w:val="22"/><w:szCs w:val="22"/>`)}
${st('Kicker', 'Kicker', '<w:keepNext/><w:spacing w:before="0" w:after="40"/>', `${f(fonts.head)}<w:b/><w:caps/><w:color w:val="${accent}"/><w:spacing w:val="20"/><w:sz w:val="17"/><w:szCs w:val="17"/>`)}
${st('Lead', 'Lead', '<w:spacing w:after="200" w:line="300" w:lineRule="auto"/>', `<w:color w:val="${muted}"/><w:sz w:val="22"/><w:szCs w:val="22"/>`)}
${st('Muted', 'Muted', '<w:keepNext/><w:spacing w:after="80"/>', `<w:color w:val="${muted}"/><w:sz w:val="16"/><w:szCs w:val="16"/>`)}
${st('ListParagraph', 'List Paragraph', '<w:spacing w:after="60"/><w:ind w:left="360"/>', '')}
${st('TOCHeading', 'TOC Heading', '<w:spacing w:after="240"/>', `${f(fonts.head)}<w:b/><w:color w:val="${primary}"/><w:sz w:val="44"/><w:szCs w:val="44"/>`)}
${st('TOC1', 'toc 1', `<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${contentW}"/></w:tabs><w:spacing w:before="120" w:after="60"/>`, `<w:b/><w:color w:val="${text}"/><w:sz w:val="22"/><w:szCs w:val="22"/>`, '<w:uiPriority w:val="39"/>')}
${st('TOC2', 'toc 2', `<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${contentW}"/></w:tabs><w:spacing w:after="40"/><w:ind w:left="300"/>`, `<w:color w:val="${muted}"/><w:sz w:val="19"/><w:szCs w:val="19"/>`, '<w:uiPriority w:val="39"/>')}
${st('Header', 'header', `<w:tabs><w:tab w:val="right" w:pos="${contentW}"/></w:tabs><w:spacing w:after="0"/>`, `<w:color w:val="${muted}"/><w:sz w:val="16"/><w:szCs w:val="16"/>`)}
${st('Footer', 'footer', `<w:tabs><w:tab w:val="right" w:pos="${contentW}"/></w:tabs><w:spacing w:after="0"/>`, `<w:color w:val="${muted}"/><w:sz w:val="16"/><w:szCs w:val="16"/>`)}
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="${accent}"/><w:u w:val="single"/></w:rPr></w:style>
<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>`;
    }
    function numberingXml() {
      const bulletLvl = (i, ch, color) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${ch}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${360 + i * 360}" w:hanging="260"/></w:pPr><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:color w:val="${color}"/></w:rPr></w:lvl>`;
      const decLvl = (i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${i % 2 ? 'lowerLetter' : 'decimal'}"/><w:lvlText w:val="%${i + 1}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${360 + i * 360}" w:hanging="300"/></w:pPr><w:rPr><w:color w:val="${primary}"/><w:b/></w:rPr></w:lvl>`;
      const bullets = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => bulletLvl(i, i % 2 ? '–' : '•', i % 2 ? muted : accent)).join('');
      const decs = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(decLvl).join('');
      return XML + `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${bullets}</w:abstractNum><w:abstractNum w:abstractNumId="2"><w:multiLevelType w:val="hybridMultilevel"/>${decs}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>${numInstances.map((n) => `<w:num w:numId="${n.numId}"><w:abstractNumId w:val="${n.abstractId}"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join('')}</w:numbering>`;
    }

    // ----- assemble -----
    function toBytes(meta = {}) {
      // Header: logo (or company name) on the left, a short line on the right. Footer: text and page numbers.
      const hdrRels = partRelsTarget();
      const ftrRels = partRelsTarget();
      const h = meta.header || {};
      const logoRun = h.logo ? imageXml(h.logo, 1700, 420, hdrRels) : run(h.company || '', { bold: true, color: primary, size: 9 });
      const headerInner = para([logoRun, tab(), run(h.right || '', { color: muted, size: 8 })], { style: 'Header', border: { bottom: { sz: 6, color: palette.rule, space: 6 } } });
      const ft = meta.footer || {};
      const footerInner = para([run(ft.left || '', { color: muted, size: 8 }), tab(), run('Page ', { color: muted, size: 8 }), field('PAGE', '1', { color: muted, size: 8 }), run(' of ', { color: muted, size: 8 }), field('NUMPAGES', '1', { color: muted, size: 8 })], { style: 'Footer', border: { top: { sz: 6, color: palette.rule, space: 6 } } })
        + (ft.note ? para(run(ft.note, { color: muted, size: 7, italic: true }), { style: 'Footer', before: 40 }) : '');
      const relsXml = (list) => XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + list.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('') + '</Relationships>';

      const sect = `<w:sectPr><w:headerReference w:type="default" r:id="rId5"/><w:headerReference w:type="first" r:id="rId7"/><w:footerReference w:type="default" r:id="rId6"/><w:footerReference w:type="first" r:id="rId8"/><w:pgSz w:w="${page.w}" w:h="${page.h}"/><w:pgMar w:top="${margin.top}" w:right="${margin.right}" w:bottom="${margin.bottom}" w:left="${margin.left}" w:header="${margin.header}" w:footer="${margin.footer}" w:gutter="0"/><w:cols w:space="708"/><w:titlePg/><w:docGrid w:linePitch="360"/></w:sectPr>`;
      const documentXml = XML + `<w:document ${NS_W}><w:body>${body.join('')}${sect}</w:body></w:document>`;
      const docRels = [
        { id: 'rId1', type: REL + '/styles', target: 'styles.xml' },
        { id: 'rId2', type: REL + '/settings', target: 'settings.xml' },
        { id: 'rId3', type: REL + '/numbering', target: 'numbering.xml' },
        { id: 'rId4', type: REL + '/fontTable', target: 'fontTable.xml' },
        { id: 'rId5', type: REL + '/header', target: 'header1.xml' },
        { id: 'rId6', type: REL + '/footer', target: 'footer1.xml' },
        { id: 'rId7', type: REL + '/header', target: 'header2.xml' },
        { id: 'rId8', type: REL + '/footer', target: 'footer2.xml' },
        ...rels,
      ];
      const settings = XML + `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/>${meta.updateFields ? '<w:updateFields w:val="true"/>' : ''}<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;
      const fontTable = XML + `<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${[...new Set([fonts.head, fonts.body, 'Arial'])].map((nm) => `<w:font w:name="${esc(nm)}"/>`).join('')}</w:fonts>`;
      const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
      const core = XML + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(meta.title || '')}</dc:title><dc:subject>${esc(meta.subject || '')}</dc:subject><dc:creator>${esc(meta.author || '')}</dc:creator><cp:lastModifiedBy>${esc(meta.author || '')}</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
      const app = XML + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Microsoft Office Word</Application></Properties>';
      const types = XML + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/word/footer2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>${contentOverrides.join('')}</Types>`;
      const out = [
        { name: '[Content_Types].xml', data: types },
        { name: '_rels/.rels', data: XML + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/></Relationships>` },
        { name: 'docProps/core.xml', data: core },
        { name: 'docProps/app.xml', data: app },
        { name: 'word/document.xml', data: documentXml },
        { name: 'word/_rels/document.xml.rels', data: relsXml(docRels) },
        { name: 'word/styles.xml', data: stylesXml() },
        { name: 'word/settings.xml', data: settings },
        { name: 'word/numbering.xml', data: numberingXml() },
        { name: 'word/fontTable.xml', data: fontTable },
        { name: 'word/header1.xml', data: part('header', headerInner) },
        { name: 'word/footer1.xml', data: part('footer', footerInner) },
        { name: 'word/header2.xml', data: part('header', para('', { style: 'Header' })) },
        { name: 'word/footer2.xml', data: part('footer', ft.cover ? para(run(ft.cover, { color: muted, size: 7.5 }), { style: 'Footer' }) : para('', { style: 'Footer' })) },
        ...files,
      ];
      if (hdrRels.list.length) out.push({ name: 'word/_rels/header1.xml.rels', data: relsXml(hdrRels.list) });
      if (ftrRels.list.length) out.push({ name: 'word/_rels/footer1.xml.rels', data: relsXml(ftrRels.list) });
      return zip(out);
    }

    return {
      page, margin, contentW, fonts, palette, series,
      run, link, para, tab, pageBreak, field, table, chart, newList, panel, pill,
      image: (img, maxW, maxH) => imageXml(img, maxW, maxH),
      add: (...xml) => { for (const x of xml) if (x) body.push(x); },
      toBytes,
      tint, shade, onColor,
    };
  }

  // Reads pixel size from PNG or JPEG bytes.
  function imageSize(bytes) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50) {
      const v = new DataView(bytes.buffer, bytes.byteOffset);
      return { type: 'png', width: v.getUint32(16), height: v.getUint32(20) };
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      let i = 2;
      while (i < bytes.length) {
        if (bytes[i] !== 0xff) { i++; continue; }
        const m = bytes[i + 1];
        const len = (bytes[i + 2] << 8) | bytes[i + 3];
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
          return { type: 'jpeg', height: (bytes[i + 5] << 8) | bytes[i + 6], width: (bytes[i + 7] << 8) | bytes[i + 8] };
        }
        i += 2 + len;
      }
      return { type: 'jpeg', width: 0, height: 0 };
    }
    return null;
  }

  root.ReportDocx = { createDocument, imageSize, zip, crc32, tint, shade, onColor, hex };
})(typeof self !== 'undefined' ? self : globalThis);
