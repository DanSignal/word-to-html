const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { DOMParser } = require('@xmldom/xmldom');

// Chinese numbering mapping
const CHINESE_NUMS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十'];

// Load CSS from demo.css
const CSS = (() => {
  try {
    const cssPath = path.join(__dirname, 'demo.css');
    let css = fs.readFileSync(cssPath, 'utf-8');
    return `<style>${css}</style>`;
  } catch {
    return '<style></style>';
  }
})();

// XML namespace constants
const NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function tag(name) {
  return name; // @xmldom doesn't use namespace-aware selectors; match by localName
}

function getLocalName(node) {
  return node.localName || node.nodeName;
}

// ============================================================
// XML text extraction
// ============================================================

function isInsideDel(node) {
  let parent = node.parentNode;
  while (parent) {
    if (getLocalName(parent) === 'del') return true;
    parent = parent.parentNode;
  }
  return false;
}

function getAllText(paraEl) {
  const texts = [];
  function walk(el) {
    if (getLocalName(el) === 't' && !isInsideDel(el)) {
      if (el.textContent) texts.push(el.textContent);
    }
    for (let child = el.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) walk(child); // ELEMENT_NODE
    }
  }
  walk(paraEl);
  return texts.join('');
}

// ============================================================
// Character style cache
// ============================================================

function buildCharStyleCache(stylesXml) {
  if (!stylesXml) return {};
  const cache = {};
  const doc = new DOMParser().parseFromString(stylesXml, 'text/xml');
  const styles = doc.getElementsByTagNameNS(NS, 'style') || doc.getElementsByTagName('w:style');
  // Get all elements with tag "style"
  const allStyles = doc.getElementsByTagName('*');
  for (let i = 0; i < allStyles.length; i++) {
    const el = allStyles[i];
    if (getLocalName(el) !== 'style') continue;
    const type = el.getAttributeNS(NS, 'type') || el.getAttribute('w:type');
    if (type !== 'character') continue;
    const styleId = el.getAttributeNS(NS, 'styleId') || el.getAttribute('w:styleId');
    const rPr = findChild(el, 'rPr');
    let bold = false, underline = false;
    if (rPr) {
      const b = findChild(rPr, 'b');
      if (b) {
        const val = b.getAttributeNS(NS, 'val') || b.getAttribute('w:val');
        if (!val || val === 'true' || val === '1') bold = true;
      }
      const u = findChild(rPr, 'u');
      if (u) {
        const val = u.getAttributeNS(NS, 'val') || u.getAttribute('w:val');
        if (!val || val === 'true' || val === '1' || val === 'single') underline = true;
      }
    }
    cache[styleId] = { bold, underline };
  }
  return cache;
}

function findChild(parent, localName) {
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1 && getLocalName(child) === localName) return child;
  }
  return null;
}

function findChildren(parent, localName) {
  const result = [];
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1 && getLocalName(child) === localName) result.push(child);
  }
  return result;
}

function findAllDescendants(parent, localName) {
  const result = [];
  function walk(el) {
    if (getLocalName(el) === localName) result.push(el);
    for (let child = el.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) walk(child);
    }
  }
  walk(parent);
  return result;
}

// ============================================================
// Run formatting: resolve character styles + direct formatting
// ============================================================

function getRunFormatting(rEl, charStyleCache) {
  const rPr = findChild(rEl, 'rPr');
  if (!rPr) return { bold: false, underline: false };

  let isBold = false;
  let isUnderline = false;

  // Check character style reference
  const rStyle = findChild(rPr, 'rStyle');
  if (rStyle) {
    const csVal = rStyle.getAttributeNS(NS, 'val') || rStyle.getAttribute('w:val');
    const cs = charStyleCache[csVal] || {};
    if (cs.bold) isBold = true;
    if (cs.underline) isUnderline = true;
  }

  // Direct formatting overrides
  const b = findChild(rPr, 'b');
  if (b) {
    const val = b.getAttributeNS(NS, 'val') || b.getAttribute('w:val');
    if (!val || val === 'true' || val === '1') isBold = true;
    else isBold = false;
  }

  const u = findChild(rPr, 'u');
  if (u) {
    const val = u.getAttributeNS(NS, 'val') || u.getAttribute('w:val');
    if (!val || val === 'true' || val === '1' || val === 'single') isUnderline = true;
    else isUnderline = false;
  }

  return { bold: isBold, underline: isUnderline };
}

// ============================================================
// Paragraph formatting
// ============================================================

function getParaAlignment(paraEl) {
  const pPr = findChild(paraEl, 'pPr');
  if (pPr) {
    const jc = findChild(pPr, 'jc');
    if (jc) return jc.getAttributeNS(NS, 'val') || jc.getAttribute('w:val');
  }
  return null;
}

function getExplicitIndent(paraEl) {
  const pPr = findChild(paraEl, 'pPr');
  if (pPr) {
    const ind = findChild(pPr, 'ind');
    if (ind) {
      const fl = ind.getAttributeNS(NS, 'firstLine') || ind.getAttribute('w:firstLine');
      const left = ind.getAttributeNS(NS, 'left') || ind.getAttribute('w:left');
      if ((fl && parseInt(fl) > 0) || (left && parseInt(left) > 0)) return true;
    }
  }
  return false;
}

function buildStyleIndentCache(stylesXml) {
  if (!stylesXml) return new Set();

  const cache = new Set();
  const doc = new DOMParser().parseFromString(stylesXml, 'text/xml');
  const allEls = doc.getElementsByTagName('*');
  for (let i = 0; i < allEls.length; i++) {
    const el = allEls[i];
    if (getLocalName(el) !== 'style') continue;
    const sId = el.getAttributeNS(NS, 'styleId') || el.getAttribute('w:styleId');

    const pPr = findChild(el, 'pPr');
    if (pPr) {
      const ind = findChild(pPr, 'ind');
      if (ind) {
        const fl = ind.getAttributeNS(NS, 'firstLine') || ind.getAttribute('w:firstLine');
        const left = ind.getAttributeNS(NS, 'left') || ind.getAttribute('w:left');
        const flc = ind.getAttributeNS(NS, 'firstLineChars') || ind.getAttribute('w:firstLineChars');
        if ((fl && parseInt(fl) > 0) || (left && parseInt(left) > 0) || (flc && parseInt(flc) > 0)) {
          cache.add(sId);
        }
      }
    }
  }
  return cache;
}

// ============================================================
// Numbering
// ============================================================

function buildNumMapping(numberingXml) {
  if (!numberingXml) return { numToAbstract: {}, abstractDefs: {} };

  const doc = new DOMParser().parseFromString(numberingXml, 'text/xml');
  const numToAbstract = {};
  const abstractDefs = {};

  const allEls = doc.getElementsByTagName('*');

  // num -> abstractNumId + lvlOverrides
  const numOverrides = {};

  for (let i = 0; i < allEls.length; i++) {
    const el = allEls[i];
    if (getLocalName(el) !== 'num') continue;
    const numId = el.getAttributeNS(NS, 'numId') || el.getAttribute('w:numId');
    const absRef = findChild(el, 'abstractNumId');
    if (absRef) {
      const absId = absRef.getAttributeNS(NS, 'val') || absRef.getAttribute('w:val');
      numToAbstract[numId] = absId;
    }
    // Collect lvlOverrides for this num
    const overrides = findChildren(el, 'lvlOverride');
    for (const ovr of overrides) {
      const ilvl = ovr.getAttributeNS(NS, 'ilvl') || ovr.getAttribute('w:ilvl');
      const startOvr = findChild(ovr, 'startOverride');
      if (startOvr && ilvl !== null) {
        const startVal = startOvr.getAttributeNS(NS, 'val') || startOvr.getAttribute('w:val');
        if (startVal) {
          if (!numOverrides[numId]) numOverrides[numId] = {};
          numOverrides[numId][String(ilvl)] = parseInt(startVal);
        }
      }
    }
  }

  // abstractNum definitions
  for (let i = 0; i < allEls.length; i++) {
    const el = allEls[i];
    if (getLocalName(el) !== 'abstractNum') continue;
    const absId = el.getAttributeNS(NS, 'abstractNumId') || el.getAttribute('w:abstractNumId');
    const lvlDefs = {};
    const lvls = findChildren(el, 'lvl');
    for (const lvl of lvls) {
      const ilvl = lvl.getAttributeNS(NS, 'ilvl') || lvl.getAttribute('w:ilvl');
      const numFmt = findChild(lvl, 'numFmt');
      const lvlText = findChild(lvl, 'lvlText');
      const rPr = findChild(lvl, 'rPr');
      let fmt = null, template = null, hasBold = false;
      if (numFmt) fmt = numFmt.getAttributeNS(NS, 'val') || numFmt.getAttribute('w:val');
      if (lvlText) template = lvlText.getAttributeNS(NS, 'val') || lvlText.getAttribute('w:val');
      if (rPr) {
        const b = findChild(rPr, 'b');
        if (b) hasBold = true;
      }
      lvlDefs[ilvl] = { fmt, template, hasBold };
    }
    abstractDefs[absId] = lvlDefs;
  }

  return { numToAbstract, abstractDefs, numOverrides };
}

function getNumInfo(paraEl, numMapping) {
  const pPr = findChild(paraEl, 'pPr');
  if (!pPr) return { numId: null, ilvl: null, numBold: false, numFmt: null, startOverride: null };

  const numPr = findChild(pPr, 'numPr');
  if (!numPr) return { numId: null, ilvl: null, numBold: false, numFmt: null, startOverride: null };

  const numIdEl = findChild(numPr, 'numId');
  const ilvlEl = findChild(numPr, 'ilvl');
  if (!numIdEl) return { numId: null, ilvl: null, numBold: false, numFmt: null, startOverride: null };

  const numId = numIdEl.getAttributeNS(NS, 'val') || numIdEl.getAttribute('w:val');
  const ilvl = ilvlEl ? parseInt(ilvlEl.getAttributeNS(NS, 'val') || ilvlEl.getAttribute('w:val')) : 0;

  const absId = numMapping.numToAbstract[numId];
  if (!absId) return { numId, ilvl, numBold: false, numFmt: null, startOverride: null };

  const lvlDefs = numMapping.abstractDefs[absId];
  if (!lvlDefs) return { numId, ilvl, numBold: false, numFmt: null, startOverride: null };

  const def = lvlDefs[String(ilvl)] || lvlDefs[ilvl];
  if (!def) return { numId, ilvl, numBold: false, numFmt: null, startOverride: null };

  // Check for startOverride
  const overrides = numMapping.numOverrides[numId];
  let startOverride = null;
  if (overrides && overrides[String(ilvl)] !== undefined) {
    startOverride = overrides[String(ilvl)];
  }

  return {
    numId, ilvl,
    numBold: def.hasBold,
    numFmt: def.fmt && def.template ? { fmt: def.fmt, template: def.template } : null,
    startOverride
  };
}

function formatNumber(num, fmtInfo) {
  const { fmt, template } = fmtInfo;
  let text;

  if (fmt === 'japaneseCounting' || fmt === 'chineseCountingThousand') {
    text = num < CHINESE_NUMS.length ? CHINESE_NUMS[num] : String(num);
  } else if (fmt === 'decimal') {
    text = String(num);
  } else if (fmt === 'lowerLetter') {
    text = String.fromCharCode('a'.charCodeAt(0) + num - 1);
  } else if (fmt === 'lowerRoman') {
    text = toRoman(num).toLowerCase();
  } else {
    text = String(num);
  }

  let result = template.replace('%1', text);
  result = result.replace('%2', text);
  result = result.replace('%3', text);
  return result;
}

function toRoman(n) {
  const values = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
    [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let result = '';
  for (const [v, c] of values) {
    while (n >= v) { result += c; n -= v; }
  }
  return result;
}

// ============================================================
// Paragraph conversion
// ============================================================

function convertParagraph(paraEl, styleId, charStyleCache, numMapping, numCounter, styleIndentCache, imageMap) {
  const fullText = getAllText(paraEl).trim();
  const alignment = getParaAlignment(paraEl);
  const hasExplicitIndent = getExplicitIndent(paraEl);
  const hasStyleIndent = styleIndentCache.has(styleId);
  const { numId, ilvl, numBold, numFmt, startOverride } = getNumInfo(paraEl, numMapping);

  // Number prefix
  let numPrefix = '';
  if (numId !== null && numFmt) {
    const key = `${numId}:${ilvl}`;
    if (startOverride !== null && numCounter[key] === undefined) {
      numCounter[key] = startOverride - 1;
    }
    numCounter[key] = (numCounter[key] || 0) + 1;
    numPrefix = formatNumber(numCounter[key], numFmt);
  }

  if (!fullText && !numPrefix) {
    return '<p class="indent">&nbsp;</p>';
  }

  // Process runs with formatting
  const runsHtml = [];
  let allRunsBold = true;
  let hasRunsWithText = false;

  const allREls = findAllDescendants(paraEl, 'r');
  for (const rEl of allREls) {
    if (isInsideDel(rEl)) continue;

    // Handle line break (<w:br/>)
    const hasBr = !!findChild(rEl, 'br');
    if (hasBr) runsHtml.push('<br>');

    // Handle images (<w:drawing>)
    const drawing = findChild(rEl, 'drawing');
    if (drawing && imageMap) {
      const imgHtml = extractImageHtml(drawing, imageMap);
      if (imgHtml) {
        runsHtml.push(imgHtml);
        continue;
      }
    }

    const tEl = findChild(rEl, 't');
    const runText = (tEl && tEl.textContent) ? tEl.textContent : '';
    if (!runText.trim()) {
      runsHtml.push(runText);
      continue;
    }

    hasRunsWithText = true;
    const { bold: isBold, underline: isUnderline } = getRunFormatting(rEl, charStyleCache);

    if (!isBold) allRunsBold = false;

    if (isBold && isUnderline) {
      runsHtml.push(`<u><b><span class="weight">${runText}</span></b></u>`);
    } else if (isBold) {
      runsHtml.push(`<b><span class="weight">${runText}</span></b>`);
    } else if (isUnderline) {
      runsHtml.push(`<u>${runText}</u>`);
    } else {
      runsHtml.push(runText);
    }
  }

  let inner;
  if (!hasRunsWithText && numPrefix) {
    inner = numPrefix;
  } else if (allRunsBold && hasRunsWithText) {
    inner = numPrefix + runsHtml.join('');
  } else {
    inner = numPrefix + runsHtml.join('');
  }

  // Indent logic: explicit indent always applies; style indent applies for subsections
  const isMajorSection = (
    allRunsBold && hasRunsWithText &&
    numFmt !== null &&
    (numFmt.fmt === 'japaneseCounting' || numFmt.fmt === 'chineseCountingThousand')
  );

  const hasIndent = isMajorSection ? hasExplicitIndent : (hasExplicitIndent || hasStyleIndent);

  if (alignment === 'center') {
    if (allRunsBold) {
      return `<p class="title"><b><span class="weight">${inner}</span></b></p>`;
    }
    return `<p class="title">${inner}</p>`;
  }

  if (alignment === 'right') {
    return `<p style="text-align: right;">${inner}</p>`;
  }

  if (isMajorSection) {
    return `<p><b><span class="weight">${inner}</span></b></p>`;
  }

  const cls = hasIndent ? ' class="indent"' : '';
  if (allRunsBold && hasRunsWithText) {
    return `<p${cls}><b><span class="weight">${inner}</span></b></p>`;
  }
  return `<p${cls}>${inner}</p>`;
}

// ============================================================
// Table conversion
// ============================================================

function convertTable(tableEl, charStyleCache, imageMap) {
  const rows = findChildren(tableEl, 'tr');
  const rowsHtml = [];
  // Track pending rowspans per column index
  const rowspanTracker = {};

  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri];
    const cells = findChildren(row, 'tc');
    const cellsHtml = [];
    let colIdx = 0;

    for (let ci = 0; ci < cells.length; ci++) {
      const cell = cells[ci];

      // Skip if this column index is covered by a pending rowspan
      while (rowspanTracker[colIdx] && rowspanTracker[colIdx] > 1) {
        rowspanTracker[colIdx]--;
        colIdx++;
      }

      // Check vMerge
      const tcPr = findChild(cell, 'tcPr');
      let vMerge = null;
      let gridSpan = 1;
      if (tcPr) {
        const vm = findChild(tcPr, 'vMerge');
        if (vm) {
          const vmVal = vm.getAttributeNS(NS, 'val') || vm.getAttribute('w:val');
          vMerge = vmVal || 'continue'; // no val attribute means "restart"
        }
        const gs = findChild(tcPr, 'gridSpan');
        if (gs) {
          const val = gs.getAttributeNS(NS, 'val') || gs.getAttribute('w:val');
          if (val) gridSpan = parseInt(val);
        }
      }

      // Handle vertical merge
      if (vMerge === 'restart' || (vMerge && vMerge !== 'continue')) {
        // Count how many following rows continue this merge
        let rowspan = 1;
        for (let rr = ri + 1; rr < rows.length; rr++) {
          const nextCells = findChildren(rows[rr], 'tc');
          // Find the cell at the same column position
          let ncIdx = 0, actualCi = 0;
          for (let cc = 0; cc < ci && actualCi < (nextCells.length); cc++) {
            actualCi++;
          }
          // Simple approach: look at the cell at same index ci
          // This is approximate — proper implementation needs full grid tracking
          if (ci < nextCells.length) {
            const nextTcPr = findChild(nextCells[ci], 'tcPr');
            if (nextTcPr) {
              const nextVm = findChild(nextTcPr, 'vMerge');
              if (nextVm) {
                const nextVmVal = nextVm.getAttributeNS(NS, 'val') || nextVm.getAttribute('w:val');
                if (!nextVmVal || nextVmVal === 'continue') {
                  rowspan++;
                  continue;
                }
              }
            }
          }
          break;
        }
        if (rowspan > 1) {
          rowspanTracker[colIdx] = rowspan;
        }
      } else if (vMerge === 'continue') {
        // This cell is covered by the rowspan above, skip it
        colIdx += gridSpan;
        continue;
      }

      // Format cell content from runs
      const cellParts = [];
      const allREls = findAllDescendants(cell, 'r');
      for (const rEl of allREls) {
        // Handle line break
        if (findChild(rEl, 'br')) cellParts.push('<br>');

        // Handle image
        const drawing = findChild(rEl, 'drawing');
        if (drawing && imageMap) {
          const imgHtml = extractImageHtml(drawing, imageMap);
          if (imgHtml) { cellParts.push(imgHtml); continue; }
        }

        const tEl = findChild(rEl, 't');
        const runText = (tEl && tEl.textContent) ? tEl.textContent : '';
        const { bold: isBold, underline: isUnderline } = getRunFormatting(rEl, charStyleCache);

        if (isBold && isUnderline) {
          cellParts.push(`<u><b><span class="weight">${runText}</span></b></u>`);
        } else if (isBold) {
          cellParts.push(`<b><span class="weight">${runText}</span></b>`);
        } else if (isUnderline) {
          cellParts.push(`<u>${runText}</u>`);
        } else {
          cellParts.push(runText);
        }
      }

      const cellText = cellParts.join('').trim();

      // Build attributes
      const attrs = [];
      if (gridSpan > 1) attrs.push(`colspan="${gridSpan}"`);
      const pendingRowspan = rowspanTracker[colIdx];
      if (pendingRowspan && pendingRowspan > 1) {
        attrs.push(`rowspan="${pendingRowspan}"`);
        rowspanTracker[colIdx] = 0; // consumed
      }
      const attrStr = attrs.length ? ' ' + attrs.join(' ') : '';

      cellsHtml.push(`<td${attrStr}><p>${cellText || '&nbsp;'}</p></td>`);
      colIdx += gridSpan;
    }

    rowsHtml.push('<tr>' + cellsHtml.join('') + '</tr>');
  }

  return '<table class="tb" width="100%" cellspacing="0"><tbody>' + rowsHtml.join('') + '</tbody></table>';
}

// ============================================================
// Image extraction
// ============================================================

const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';

function buildImageMap(zip) {
  // Parse word/_rels/document.xml.rels to get image relationships
  const relsEntry = zip.getEntry('word/_rels/document.xml.rels');
  if (!relsEntry) return {};

  const relsXml = relsEntry.getData().toString('utf-8');
  const doc = new DOMParser().parseFromString(relsXml, 'text/xml');
  const relationships = doc.getElementsByTagName('*');
  const rIdToPath = {};

  for (let i = 0; i < relationships.length; i++) {
    const el = relationships[i];
    if (getLocalName(el) !== 'Relationship') continue;
    const elType = el.getAttribute('Type') || '';
    if (!elType.includes('/image')) continue;
    const id = el.getAttribute('Id') || '';
    const target = el.getAttribute('Target') || '';
    if (id && target) {
      // Target is relative to word/ directory
      rIdToPath[id] = 'word/' + target;
    }
  }

  const imageMap = {};
  for (const [rId, zipPath] of Object.entries(rIdToPath)) {
    const imgEntry = zip.getEntry(zipPath);
    if (!imgEntry) continue;
    const imgData = imgEntry.getData();
    const ext = zipPath.split('.').pop().toLowerCase();
    const mimeMap = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml', webp: 'image/webp' };
    const mime = mimeMap[ext] || 'image/png';
    const base64 = imgData.toString('base64');
    imageMap[rId] = `data:${mime};base64,${base64}`;
  }

  return imageMap;
}

function extractImageHtml(drawingEl, imageMap) {
  // Find r:embed attribute in the drawing tree
  function findEmbed(el) {
    const embed = el.getAttributeNS && el.getAttributeNS(R_NS, 'embed');
    if (embed) return embed;
    // Try prefix-based as fallback
    for (let i = 0; el.attributes && i < el.attributes.length; i++) {
      const attr = el.attributes[i];
      if ((attr.name === 'r:embed' || attr.localName === 'embed') && attr.value) {
        return attr.value;
      }
    }
    // Recurse into children
    for (let child = el.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) {
        const result = findEmbed(child);
        if (result) return result;
      }
    }
    return null;
  }

  const rId = findEmbed(drawingEl);
  if (rId && imageMap[rId]) {
    return `<img src="${imageMap[rId]}" style="max-width:100%;height:auto;" />`;
  }
  // Try alternate approach: find all blip elements and check their embed attribute
  const allEls = drawingEl.getElementsByTagName('*');
  for (let i = 0; i < allEls.length; i++) {
    const el = allEls[i];
    if (getLocalName(el) === 'blip') {
      const embed = el.getAttributeNS(R_NS, 'embed') || el.getAttribute('r:embed');
      if (embed && imageMap[embed]) {
        return `<img src="${imageMap[embed]}" style="max-width:100%;height:auto;" />`;
      }
    }
  }
  return null;
}

// ============================================================
// Main conversion entry
// ============================================================

function docxToHtml(filePath) {
  const zip = new AdmZip(filePath);
  const entries = zip.getEntries();

  let documentXml = '';
  let stylesXml = '';
  let numberingXml = '';

  for (const entry of entries) {
    if (entry.entryName === 'word/document.xml') {
      documentXml = entry.getData().toString('utf-8');
    } else if (entry.entryName === 'word/styles.xml') {
      stylesXml = entry.getData().toString('utf-8');
    } else if (entry.entryName === 'word/numbering.xml') {
      numberingXml = entry.getData().toString('utf-8');
    }
  }

  if (!documentXml) {
    throw new Error('Invalid .docx: missing word/document.xml');
  }

  const charStyleCache = buildCharStyleCache(stylesXml);
  const styleIndentCache = buildStyleIndentCache(stylesXml);
  const numMapping = buildNumMapping(numberingXml);
  const numCounter = {};
  const imageMap = buildImageMap(zip);

  const doc = new DOMParser().parseFromString(documentXml, 'text/xml');
  const body = findChild(doc.documentElement, 'body');
  if (!body) throw new Error('Missing <w:body> in document.xml');

  const parts = [CSS, '<div class="contract">'];

  // Process body children, recursing into wrappers (sdt, hyperlink, smartTag)
  function processChildren(parent) {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const tag = getLocalName(child);

      if (tag === 'p') {
        const pPr = findChild(child, 'pPr');
        let styleId = 'Normal';
        if (pPr) {
          const pStyle = findChild(pPr, 'pStyle');
          if (pStyle) {
            styleId = pStyle.getAttributeNS(NS, 'val') || pStyle.getAttribute('w:val') || 'Normal';
          }
        }
        parts.push(convertParagraph(child, styleId, charStyleCache, numMapping, numCounter, styleIndentCache, imageMap));
      } else if (tag === 'tbl') {
        parts.push(convertTable(child, charStyleCache, imageMap));
      } else if (tag === 'sdt' || tag === 'hyperlink' || tag === 'smartTag') {
        // Recurse into wrapper elements — they contain p, tbl, or nested wrappers
        processChildren(child);
      }
    }
  }

  processChildren(body);

  parts.push('</div>');
  return parts.join('\n');
}

module.exports = { docxToHtml };
