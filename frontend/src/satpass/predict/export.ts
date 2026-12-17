import type { PassRow } from './types';
import { clockInZone, durationLabel } from './time';

function clockOnly(isoUtc: string, timeZone: string): string {
  return clockInZone(Date.parse(isoUtc), timeZone, false, true);
}

export function passExportRows(passes: PassRow[], timeZone: string): { headers: string[]; rows: string[][] } {
  const headers = ['Satellite name', 'Enter', 'Left', 'Duration', 'Swath'];
  const rows = passes.map((p) => [
    p.satelliteName,
    clockOnly(p.startUtc, timeZone),
    clockOnly(p.endUtc, timeZone),
    durationLabel(p.durationSec),
    p.swathKm == null ? '' : `${p.swathKm} km`,
  ]);
  return { headers, rows };
}

function xmlEscape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function sheetXml(headers: string[], rows: string[][]): string {
  const cell = (ref: string, value: string) =>
    `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(value)}</t></is></c>`;
  const colLetter = (i: number) => {
    let n = i;
    let s = '';
    while (n >= 0) {
      s = String.fromCharCode((n % 26) + 65) + s;
      n = Math.floor(n / 26) - 1;
    }
    return s;
  };
  const lines = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>',
    `<row r="1">${headers.map((h, i) => cell(`${colLetter(i)}1`, h)).join('')}</row>`,
  ];
  rows.forEach((row, ri) => {
    const r = ri + 2;
    lines.push(`<row r="${r}">${row.map((v, i) => cell(`${colLetter(i)}${r}`, v)).join('')}</row>`);
  });
  lines.push('</sheetData></worksheet>');
  return lines.join('');
}

async function zipStore(files: { name: string; data: Uint8Array }[]): Promise<Blob> {
  const crcTable = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })();
  const crc32 = (buf: Uint8Array) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const u16 = (n: number) => {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, n, true);
    return b;
  };
  const u32 = (n: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, true);
    return b;
  };
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const encoder = new TextEncoder();
  for (const f of files) {
    const name = encoder.encode(f.name);
    const crc = crc32(f.data);
    const local = [
      u32(0x04034b50),
      u16(20),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(crc),
      u32(f.data.length),
      u32(f.data.length),
      u16(name.length),
      u16(0),
      name,
      f.data,
    ];
    const localBuf = concat(local);
    parts.push(localBuf);
    central.push(
      concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(crc),
        u32(f.data.length),
        u32(f.data.length),
        u16(name.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        name,
      ]),
    );
    offset += localBuf.length;
  }
  const centralBuf = concat(central);
  const end = concat([u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(centralBuf.length), u32(offset), u16(0)]);
  return new Blob([concat([...parts, centralBuf, end])], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const n = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export function fileStem(title: string, fallback = 'satpass-report'): string {
  return title.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || fallback;
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 2500);
}

function pdfText(value: string): string {
  return value
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function asciiBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i += 1) bytes[i] = value.charCodeAt(i) & 0x7f;
  return bytes;
}

/** Browser-side PDF so the PDF button still downloads a file the reader can open. */
export function downloadPdf(filename: string, title: string, headers: string[], rows: string[][]) {
  const pageW = 842;
  const pageH = 595;
  const margin = 28;
  const font = 8;
  const lineH = 12;
  const cols = Math.max(headers.length, 1);
  const colW = (pageW - margin * 2) / cols;
  const maxRows = Math.floor((pageH - margin * 2 - 36) / lineH);
  const body = [headers, ...rows];
  const pages: string[][][] = [];
  for (let i = 0; i < body.length; i += maxRows) pages.push(body.slice(i, i + maxRows));
  if (!pages.length) pages.push([headers]);

  const objects: string[] = [];
  const add = (bodyText: string) => {
    objects.push(bodyText);
    return objects.length;
  };
  const contentIds: number[] = [];
  pages.forEach((pageRows, pi) => {
    const cmds = [
      'BT',
      '/F1 14 Tf',
      `1 0 0 1 ${margin} ${pageH - margin - 14} Tm`,
      `(${pdfText(title)}) Tj`,
      'ET',
    ];
    pageRows.forEach((row, ri) => {
      const y = pageH - margin - 36 - ri * lineH;
      row.forEach((cell, ci) => {
        const x = margin + ci * colW;
        const text = pdfText(String(cell ?? '').slice(0, 48));
        cmds.push('BT', `/F1 ${font} Tf`, `1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm`, `(${text}) Tj`, 'ET');
      });
    });
    cmds.push('BT', '/F1 8 Tf', `1 0 0 1 ${margin} 18 Tm`, `(${pdfText(`Page ${pi + 1} of ${pages.length}`)}) Tj`, 'ET');
    const stream = cmds.join('\n');
    contentIds.push(add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`));
  });

  const pageIds = contentIds.map((cid) =>
    add(
      `<< /Type /Page /Parent @@PAGES@@ 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Contents ${cid} 0 R /Resources << /Font << /F1 @@FONT@@ 0 R >> >> >>`,
    ),
  );
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pagesId = add(`<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`);
  const catalogId = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  const finished = objects.map((obj) =>
    obj.includes('@@PAGES@@') ? obj.split('@@PAGES@@').join(String(pagesId)).split('@@FONT@@').join(String(fontId)) : obj,
  );

  const chunks: Uint8Array[] = [asciiBytes('%PDF-1.4\n')];
  let offset = chunks[0].length;
  const xref = [0];
  finished.forEach((obj, i) => {
    xref.push(offset);
    const block = asciiBytes(`${i + 1} 0 obj\n${obj}\nendobj\n`);
    chunks.push(block);
    offset += block.length;
  });
  const xrefStart = offset;
  let table = `xref\n0 ${finished.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < xref.length; i += 1) table += `${String(xref[i]).padStart(10, '0')} 00000 n \n`;
  chunks.push(asciiBytes(table));
  chunks.push(asciiBytes(`trailer\n<< /Size ${finished.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF`));
  const bytes = new Uint8Array(chunks.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  chunks.forEach((part) => {
    bytes.set(part, at);
    at += part.length;
  });
  saveBlob(new Blob([bytes], { type: 'application/pdf' }), filename.endsWith('.pdf') ? filename : `${filename}.pdf`);
}

/** Browser-side .xlsx so Excel export works even if the API is unreachable. */
export async function downloadXlsx(filename: string, headers: string[], rows: string[][]) {
  const enc = new TextEncoder();
  const sheet = sheetXml(headers, rows);
  const blob = await zipStore([
    {
      name: '[Content_Types].xml',
      data: enc.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
          '</Types>',
      ),
    },
    {
      name: '_rels/.rels',
      data: enc.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          '</Relationships>',
      ),
    },
    {
      name: 'xl/workbook.xml',
      data: enc.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          '<sheets><sheet name="AOI passes" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: enc.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
          '</Relationships>',
      ),
    },
    { name: 'xl/worksheets/sheet1.xml', data: enc.encode(sheet) },
  ]);
  saveBlob(blob, filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`);
}

export function downloadCsv(filename: string, title: string, headers: string[], rows: string[][]) {
  const esc = (c: string) => `"${c.replace(/"/g, '""')}"`;
  const text = [[title], [], headers, ...rows].map((r) => r.map(esc).join(',')).join('\n');
  saveBlob(new Blob([text], { type: 'text/csv;charset=utf-8' }), filename.endsWith('.csv') ? filename : `${filename}.csv`);
}

export async function downloadServerReport(
  format: 'xlsx' | 'pdf',
  title: string,
  headers: string[],
  rows: string[][],
) {
  const token = localStorage.getItem('access_token');
  const resp = await fetch('/api/v1/satellites/predict/export', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ format, title, headers, rows }),
  });
  const type = resp.headers.get('content-type') || '';
  if (!resp.ok || (format === 'pdf' && type && !type.includes('pdf') && !type.includes('octet-stream'))) {
    throw new Error('Export failed');
  }
  const blob = await resp.blob();
  const stem = fileStem(title);
  saveBlob(blob, format === 'pdf' ? `${stem}.pdf` : `${stem}.xlsx`);
}

export async function uploadGeometryFiles(files: File[]): Promise<GeoJSON.FeatureCollection> {
  const token = localStorage.getItem('access_token');
  const fd = new FormData();
  for (const f of files) fd.append('files', f);
  const resp = await fetch('/api/v1/satellites/predict/geometry', {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: fd,
  });
  if (!resp.ok) {
    const detail = await resp.text();
    let message = detail.trim();
    try {
      const body = JSON.parse(detail) as { detail?: unknown };
      if (typeof body.detail === 'string' && body.detail.trim()) message = body.detail.trim();
    } catch {
      /* The server sent plain text. */
    }
    throw new Error(message || 'Could not parse the uploaded file.');
  }
  const data = (await resp.json()) as { geojson: GeoJSON.FeatureCollection };
  return data.geojson;
}
