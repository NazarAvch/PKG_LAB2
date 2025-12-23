// Поддерживаемые расширения
const exts = ['jpg', 'jpeg', 'png', 'gif', 'tif', 'tiff', 'bmp', 'pcx'];

const pickDirBtn = document.getElementById('pickDirBtn');
const exportCsvBtn = document.getElementById('exportCsvBtn');
const filterInput = document.getElementById('filterInput');
const statusEl = document.getElementById('status');
const tbody = document.querySelector('#resultTable tbody');
const thead = document.querySelector('#resultTable thead');

let rows = [];     // все записи
let viewRows = []; // отфильтрованные/отсортированные
let sortKey = 'name';
let sortAsc = true;

// Выбор папки
pickDirBtn.addEventListener('click', async () => {
  if (!window.showDirectoryPicker) {
    alert('Ваш браузер не поддерживает выбор папки (File System Access API). Используйте Chrome/Edge.');
    return;
  }
  try {
    const dirHandle = await showDirectoryPicker();
    await scanDirectory(dirHandle);
  } catch (e) {
    console.error(e);
  }
});

// Экспорт CSV
exportCsvBtn.addEventListener('click', () => {
  const csv = toCSV(viewRows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'image_metadata.csv';
  a.click();
  URL.revokeObjectURL(url);
});

// Фильтр
filterInput.addEventListener('input', () => {
  applyFilterSortRender();
});

// Сортировка по клику на заголовок
thead.addEventListener('click', (e) => {
  const th = e.target.closest('th');
  if (!th) return;
  sortKey = th.dataset.key || sortKey;
  sortAsc = sortKey === th.dataset.key ? !sortAsc : true;
  applyFilterSortRender();
});

// Сканируем директорию
async function scanDirectory(dirHandle) {
  rows = [];
  viewRows = [];
  statusEl.textContent = 'Сканирование папки...';
  exportCsvBtn.disabled = true;
  tbody.innerHTML = '';

  let count = 0;
  const batch = [];

  for await (const entry of dirHandle.values()) {
    if (entry.kind === 'file') {
      const name = entry.name;
      const ext = name.split('.').pop().toLowerCase();
      if (!exts.includes(ext)) continue;
      try {
        const fileHandle = entry;
        const file = await fileHandle.getFile();
        const buf = await file.slice(0, 128 * 1024).arrayBuffer(); // читаем только заголовок
        const meta = await parseFile(new Uint8Array(buf), name, ext);
        batch.push(meta);
        count++;
        if (batch.length >= 300) { // батч-рендер
          rows.push(...batch);
          batch.length = 0;
          applyFilterSortRender(false);
          statusEl.textContent = `Обработано: ${count}`;
          await microDelay();
        }
      } catch (e) {
        console.warn('Ошибка чтения', name, e);
      }
    }
  }
  if (batch.length) rows.push(...batch);
  statusEl.textContent = `Готово. Файлов: ${rows.length}`;
  exportCsvBtn.disabled = rows.length === 0;
  applyFilterSortRender(true);
}

// Небольшая пауза для UI
function microDelay() {
  return new Promise(r => setTimeout(r, 0));
}

// Применить фильтр+сортировку и отрендерить
function applyFilterSortRender(finalize = false) {
  const q = filterInput.value.trim().toLowerCase();
  viewRows = rows.filter(r =>
    (!q) ||
    r.name.toLowerCase().includes(q) ||
    r.format.toLowerCase().includes(q)
  );
  viewRows.sort((a, b) => {
    const va = (a[sortKey] ?? '').toString();
    const vb = (b[sortKey] ?? '').toString();
    return (sortAsc ? 1 : -1) * va.localeCompare(vb, undefined, { numeric: true });
  });
  renderTable(viewRows, finalize);
}

// Рендер таблицы
function renderTable(list, finalize) {
  const frag = document.createDocumentFragment();
  list.forEach(item => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${escapeHtml(item.name)}</td>
      <td><span class="badge">${item.format.toUpperCase()}</span></td>
      <td>${formatSizePx(item)}</td>
      <td>${formatDpi(item)}</td>
      <td>${formatBitDepth(item)}</td>
      <td>${formatCompression(item)}</td>
      <td>${escapeHtml(item.extra || '')}</td>
    `;
    frag.appendChild(tr);
  });
  tbody.innerHTML = '';
  tbody.appendChild(frag);
  if (!list.length) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td class="empty" colspan="7">Нет подходящих файлов</td>`;
    tbody.appendChild(tr);
  }
}

// Форматтеры для ячеек
function formatSizePx(m) {
  if (m.width && m.height) return `${m.width} × ${m.height}`;
  return '—';
}
function formatDpi(m) {
  if (m.dpiX || m.dpiY) {
    const dx = m.dpiX ? Math.round(m.dpiX) : '—';
    const dy = m.dpiY ? Math.round(m.dpiY) : '—';
    return `${dx} × ${dy}`;
  }
  return '—';
}
function formatBitDepth(m) {
  if (m.bitsPerPixel) return `${m.bitsPerPixel} bpp`;
  if (m.bitsPerChannel && m.channels)
    return `${m.bitsPerChannel}×${m.channels} (${m.bitsPerChannel * m.channels} bpp)`;
  return '—';
}
function formatCompression(m) {
  return m.compression || '—';
}

// CSV
function toCSV(list) {
  const header = ['name','format','width','height','dpiX','dpiY','bitsPerPixel','compression','extra'];
  const lines = [header.join(',')];
  for (const m of list) {
    const row = header.map(k => (m[k] ?? '').toString().replace(/,/g,';'));
    lines.push(row.join(','));
  }
  return lines.join('\n');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  })[c]);
}

// ====================== Парсеры форматов ======================

// PNG: сигнатура + IHDR + pHYs + color type
function parsePNG(u8, name) {
  const sig = [137,80,78,71,13,10,26,10];
  for (let i=0;i<8;i++) if (u8[i]!==sig[i]) return null;
  let off = 8;
  let width=0, height=0, bitDepth=0, colorType=0, dpiX=null, dpiY=null;
  while (off + 12 <= u8.length) {
    const len = readU32BE(u8, off); off+=4;
    const type = readStr(u8, off, 4); off+=4;
    if (type === 'IHDR') {
      width = readU32BE(u8, off);
      height = readU32BE(u8, off+4);
      bitDepth = u8[off+8];
      colorType = u8[off+9];
    } else if (type === 'pHYs') {
      const px = readU32BE(u8, off);
      const py = readU32BE(u8, off+4);
      const unit = u8[off+8]; // 1 = метры
      if (unit === 1) {
        dpiX = px * 0.0254;
        dpiY = py * 0.0254;
      }
    }
    off += len + 4; // пропустить данные и CRC
    if (type === 'IEND') break;
  }
  const channelsMap = {0:1,2:3,3:1,4:2,6:4}; // grayscale, rgb, indexed, gray+alpha, rgba
  const channels = channelsMap[colorType] || null;
  const bitsPerPixel = channels && bitDepth ? channels * bitDepth : null;
  return {
    name, format:'png', width, height,
    dpiX, dpiY,
    bitsPerChannel: bitDepth || null,
    channels,
    bitsPerPixel,
    compression: 'DEFLATE (zlib)',
    extra: `ColorType=${colorType}`
  };
}

// JPEG: SOF0/SOF2 размеры, DQT, JFIF/EXIF dpi
function parseJPEG(u8, name) {
  if (!(u8[0]===0xFF && u8[1]===0xD8)) return null;
  let off = 2;
  let width=0, height=0, bits=8, compression='JPEG baseline', extraParts=[];
  let dpiX=null, dpiY=null;

  while (off < u8.length) {
    if (u8[off]!==0xFF) break;
    let marker = u8[off+1]; off+=2;
    if (marker === 0xD9 || marker === 0xDA) break; // EOI/SOS
    const len = readU16BE(u8, off); off+=2;
    const segment = u8.subarray(off, off+len-2);

    // SOF0 (baseline), SOF2 (progressive)
    if (marker===0xC0 || marker===0xC2) {
      bits = segment[0];
      height = readU16BE(segment, 1);
      width  = readU16BE(segment, 3);
      compression = marker===0xC2 ? 'JPEG progressive' : 'JPEG baseline';
    }
    // DQT (quantization tables)
    if (marker===0xDB) {
      extraParts.push(`DQT=${segment.length} bytes`);
    }
    // APP0 JFIF DPI
    if (marker===0xE0 && readStr(segment,0,5)==='JFIF\0') {
      const units = segment[7]; // 1=dpi, 2=dpcm
      const x = readU16BE(segment,8);
      const y = readU16BE(segment,10);
      if (units===1) { dpiX=x; dpiY=y; }
      if (units===2) { dpiX=x*2.54; dpiY=y*2.54; }
    }
    // EXIF DPI в APP1 (упрощённо: часто хранится в XResolution/YResolution)
    if (marker===0xE1 && readStr(segment,0,6)==='Exif\0\0') {
      // Упрощённая попытка найти ResolutionUnit/XRes/YRes в IFD0 (не полный TIFF-парсер)
      const exifMeta = parseTIFF(segment.subarray(6));
      if (exifMeta && exifMeta.dpiX && exifMeta.dpiY) { dpiX = exifMeta.dpiX; dpiY = exifMeta.dpiY; }
    }

    off += len-2;
  }
  return {
    name, format:'jpg',
    width, height,
    dpiX, dpiY,
    bitsPerChannel: bits || null,
    channels: 3,
    bitsPerPixel: bits ? bits*3 : null,
    compression,
    extra: extraParts.join('; ')
  };
}

// GIF: логический размер, глобальная палитра, битность из LCT
function parseGIF(u8, name) {
  const hdr = readStr(u8,0,6);
  if (hdr!=='GIF87a' && hdr!=='GIF89a') return null;
  const width = readU16LE(u8,6);
  const height= readU16LE(u8,8);
  const packed = u8[10];
  const gctFlag = (packed & 0x80) !== 0;
  const colorRes = ((packed >> 4) & 0x07) + 1; // bits per primary color - informational
  const gctSizePow = (packed & 0x07);
  const gctSize = gctFlag ? (1 << (gctSizePow + 1)) : 0;
  const colors = gctSize || 0;
  const bitDepth = gctFlag ? (gctSizePow + 1) : (colorRes);
  return {
    name, format:'gif',
    width, height,
    bitsPerPixel: 8, // палитра 8-бит индекс чаще всего
    compression: 'LZW',
    extra: `GlobalColors=${colors}`
  };
}

// BMP: BITMAPINFOHEADER
function parseBMP(u8, name) {
  if (!(u8[0]===0x42 && u8[1]===0x4D)) return null; // 'BM'
  const pixelOffset = readU32LE(u8,10);
  const dibSize = readU32LE(u8,14);
  if (dibSize < 40) return null; // ожидаем BITMAPINFOHEADER
  const width = readU32LE(u8,18);
  let height = readU32LE(u8,22);
  if (height & 0x80000000) { // top-down
    height = (~height + 1) >>> 0;
  }
  const planes = readU16LE(u8,26);
  const bpp = readU16LE(u8,28);
  const compressionId = readU32LE(u8,30);
  const compressMap = {
    0:'BI_RGB (без сжатия)',1:'BI_RLE8',2:'BI_RLE4',3:'BI_BITFIELDS',4:'BI_JPEG',5:'BI_PNG'
  };
  return {
    name, format:'bmp',
    width, height,
    bitsPerPixel: bpp,
    compression: compressMap[compressionId] || `Compression=${compressionId}`,
    extra: `Planes=${planes}, PixelOffset=${pixelOffset}`
  };
}

// TIFF: базовый парсер IFD для ключевых тегов
function parseTIFF(u8, name=null) {
  const endian = readStr(u8,0,2);
  let le;
  if (endian==='II') le = true;
  else if (endian==='MM') le = false;
  else return null;
  const magic = le ? readU16LE(u8,2) : readU16BE(u8,2);
  if (magic !== 42) return null;
  const ifdOff = le ? readU32LE(u8,4) : readU32BE(u8,4);
  if (ifdOff >= u8.length) return null;

  function getU16(off){return le?readU16LE(u8,off):readU16BE(u8,off);}
  function getU32(off){return le?readU32LE(u8,off):readU32BE(u8,off);}

  const num = getU16(ifdOff);
  let width=null, height=null, bits=null, compression=null, dpiX=null, dpiY=null, resUnit=2; // default inch
  for (let i=0;i<num;i++){
    const base = ifdOff + 2 + i*12;
    const tag = getU16(base);
    const type= getU16(base+2);
    const count=getU32(base+4);
    const valueOff = base+8;
    const valuePtr = getU32(valueOff);

    function readValue() {
      const sizeMap = {1:1,2:1,3:2,4:4,5:8}; // BYTE, ASCII, SHORT, LONG, RATIONAL
      const unitSize = sizeMap[type] || 1;
      const bytes = unitSize*count;
      const off = bytes<=4 ? valueOff : valuePtr;
      return {off, type, count};
    }
    const v = readValue();

    // helper read
    function readSHORT(off){ return le?readU16LE(u8,off):readU16BE(u8,off); }
    function readLONG(off){ return le?readU32LE(u8,off):readU32BE(u8,off); }
    function readRATIONAL(off){
      const num = le?readU32LE(u8,off):readU32BE(u8,off);
      const den = le?readU32LE(u8,off+4):readU32BE(u8,off+4);
      if (den===0) return null;
      return num/den;
    }

    // Tags
    if (tag===256) { // ImageWidth
      width = (type===3) ? readSHORT(v.off) : (type===4 ? readLONG(v.off) : width);
    }
    if (tag===257) { // ImageLength
      height = (type===3) ? readSHORT(v.off) : (type===4 ? readLONG(v.off) : height);
    }
    if (tag===258) { // BitsPerSample
      if (type===3) { bits = readSHORT(v.off); }
    }
    if (tag===259) { // Compression
      if (type===3) {
        const compId = readSHORT(v.off);
        const map = {1:'None',5:'LZW',7:'JPEG',8:'ZIP'};
        compression = map[compId] || `Compression=${compId}`;
      }
    }
    if (tag===296) { // ResolutionUnit
      resUnit = readSHORT(v.off); // 2=inches, 3=cm
    }
    if (tag===282) { // XResolution (Rational)
      if (type===5) dpiX = readRATIONAL(v.off);
    }
    if (tag===283) { // YResolution
      if (type===5) dpiY = readRATIONAL(v.off);
    }
  }
  // convert unit if cm
  if (resUnit===3) {
    if (dpiX) dpiX = dpiX * 2.54;
    if (dpiY) dpiY = dpiY * 2.54;
  }
  if (name===null) return { dpiX, dpiY }; // для EXIF внутри JPEG
  return {
    name, format:'tif',
    width, height,
    bitsPerPixel: bits || null,
    dpiX, dpiY,
    compression: compression || '—',
    extra: ''
  };
}

// PCX: заголовок ZSoft
function parsePCX(u8, name) {
  if (u8[0]!==0x0A) return null;
  const version = u8[1]; // 5 = 3.0
  const encoding = u8[2]; // 1 = RLE
  const bitsPerPixel = u8[3];
  const xmin = readU16LE(u8,4), ymin = readU16LE(u8,6);
  const xmax = readU16LE(u8,8), ymax = readU16LE(u8,10);
  const width = xmax - xmin + 1;
  const height= ymax - ymin + 1;
  const dpiX = readU16LE(u8,12);
  const dpiY = readU16LE(u8,14);
  const colorPlanes = u8[65]; // number of color planes
  const bpl = readU16LE(u8,66); // bytes per line
  const comp = encoding===1 ? 'RLE' : `Encoding=${encoding}`;
  const channels = colorPlanes;
  return {
    name, format:'pcx',
    width, height,
    dpiX, dpiY,
    bitsPerChannel: bitsPerPixel,
    channels,
    bitsPerPixel: bitsPerPixel*channels,
    compression: comp,
    extra: `BytesPerLine=${bpl}, Version=${version}`
  };
}

// Определение формата и парсинг
async function parseFile(u8, name, ext) {
  let meta = null;
  switch (ext) {
    case 'png': meta = parsePNG(u8, name); break;
    case 'jpg':
    case 'jpeg': meta = parseJPEG(u8, name); break;
    case 'gif': meta = parseGIF(u8, name); break;
    case 'bmp': meta = parseBMP(u8, name); break;
    case 'tif':
    case 'tiff': meta = parseTIFF(u8, name); break;
    case 'pcx': meta = parsePCX(u8, name); break;
  }
  if (!meta) {
    meta = { name, format: ext, compression:'—', extra:'Не удалось прочитать заголовок' };
  }
  return meta;
}

// ====================== Утилиты чтения байтов ======================
function readU16LE(u8, off){ return u8[off] | (u8[off+1]<<8); }
function readU16BE(u8, off){ return (u8[off]<<8) | u8[off+1]; }
function readU32LE(u8, off){ return (u8[off]) | (u8[off+1]<<8) | (u8[off+2]<<16) | (u8[off+3]<<24); }
function readU32BE(u8, off){ return (u8[off]<<24) | (u8[off+1]<<16) | (u8[off+2]<<8) | (u8[off+3]); }
function readStr(u8, off, len){ return String.fromCharCode(...u8.slice(off, off+len)); }
