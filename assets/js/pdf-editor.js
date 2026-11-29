/**
 * Editor Universal de PDF (PDFEditorManager)
 * Permite subir cualquier documento PDF, detectar y editar todos sus textos/campos
 * manteniendo fidelidad visual y exportando un PDF legítimo 100% vectorial y de texto nativo.
 */

const PDFEditorManager = {
  pdfDoc: null,
  originalFileName: 'documento.pdf',
  totalPages: 0,
  currentPage: 1,
  zoomLevel: 1.0,
  pagesData: {}, // { [pageNum]: { widthPt, heightPt, blocks: [], graphics: [], images: [], isScanned: false } }
  selectedBlockId: null,
  searchQuery: '',
  showOnlyEdited: false,
  undoStack: [],

  /**
   * Inicializa eventos de la pestaña Editor de PDF
   */
  init() {
    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'assets/libs/pdf.worker.min.js';
    }

    const dropzone = document.getElementById('pdf-editor-dropzone');
    const fileInput = document.getElementById('pdf-editor-input');
    const selectBtn = document.getElementById('pdf-editor-select-btn');

    if (selectBtn && fileInput) {
      selectBtn.addEventListener('click', () => fileInput.click());
    }

    if (fileInput) {
      fileInput.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (file) this.handleFileUpload(file);
        fileInput.value = '';
      });
    }

    if (dropzone) {
      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('dragover');
      });
      dropzone.addEventListener('dragleave', () => {
        dropzone.classList.remove('dragover');
      });
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
        const file = e.dataTransfer?.files?.[0];
        if (file && file.type === 'application/pdf') {
          this.handleFileUpload(file);
        } else if (file) {
          alert('Por favor suba un archivo con extensión .pdf');
        }
      });
    }

    // Controles de la barra superior del editor
    document.getElementById('btn-editor-ocr')?.addEventListener('click', async () => {
      await this.runOCROnPage(this.currentPage);
    });

    document.getElementById('btn-editor-undo')?.addEventListener('click', () => {
      this.undoLastChange();
    });

    document.getElementById('btn-editor-upload-new')?.addEventListener('click', () => {
      this.resetEditor();
    });

    document.getElementById('btn-editor-add-text')?.addEventListener('click', () => {
      this.addCustomTextBlock();
    });

    document.getElementById('btn-editor-download')?.addEventListener('click', async () => {
      await this.exportLegitimatePDF();
    });

    // Buscador de textos
    document.getElementById('pdf-editor-search')?.addEventListener('input', (e) => {
      this.searchQuery = (e.target.value || '').trim().toLowerCase();
      this.renderBlocksSidebar();
    });

    document.getElementById('pdf-editor-filter-edited')?.addEventListener('change', (e) => {
      this.showOnlyEdited = e.target.checked;
      this.renderBlocksSidebar();
    });

    // Controles de Zoom y Paginación
    document.getElementById('btn-editor-zoom-in')?.addEventListener('click', () => {
      this.zoomLevel = Math.min(2.0, +(this.zoomLevel + 0.15).toFixed(2));
      this.updatePreviewZoom();
    });
    document.getElementById('btn-editor-zoom-out')?.addEventListener('click', () => {
      this.zoomLevel = Math.max(0.5, +(this.zoomLevel - 0.15).toFixed(2));
      this.updatePreviewZoom();
    });
    document.getElementById('btn-editor-zoom-reset')?.addEventListener('click', () => {
      this.zoomLevel = 1.0;
      this.updatePreviewZoom();
    });

    document.getElementById('btn-editor-prev-page')?.addEventListener('click', async () => {
      if (this.currentPage > 1) {
        this.currentPage--;
        await this.renderActivePage();
      }
    });
    document.getElementById('btn-editor-next-page')?.addEventListener('click', async () => {
      if (this.currentPage < this.totalPages) {
        this.currentPage++;
        await this.renderActivePage();
      }
    });
  },

  /**
   * Restablece la vista para cargar otro archivo PDF
   */
  resetEditor() {
    this.pdfDoc = null;
    this.pagesData = {};
    this.selectedBlockId = null;
    this.undoStack = [];
    this.searchQuery = '';
    const searchEl = document.getElementById('pdf-editor-search');
    if (searchEl) searchEl.value = '';

    document.getElementById('pdf-editor-upload-screen').style.display = 'block';
    document.getElementById('pdf-editor-workspace').style.display = 'none';
  },

  /**
   * Carga y procesa el archivo PDF subido
   */
  async handleFileUpload(file) {
    if (!window.pdfjsLib) {
      alert('La librería PDF.js no está cargada. Recargue la página.');
      return;
    }

    try {
      showToast(`Cargando "${file.name}"...`);
      this.originalFileName = file.name.replace(/\.pdf$/i, '');
      const arrayBuffer = await file.arrayBuffer();

      const loadingTask = window.pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
      this.pdfDoc = await loadingTask.promise;
      this.totalPages = this.pdfDoc.numPages;
      this.currentPage = 1;
      this.pagesData = {};
      this.selectedBlockId = null;
      this.undoStack = [];
      this.zoomLevel = 1.0;

      // Mostrar workspace de edición
      document.getElementById('pdf-editor-upload-screen').style.display = 'none';
      document.getElementById('pdf-editor-workspace').style.display = 'block';
      document.getElementById('pdf-editor-filename').textContent = file.name;

      // Extraer todas las páginas
      for (let p = 1; p <= this.totalPages; p++) {
        await this.parsePage(p);
      }

      await this.renderActivePage();
      const firstPage = this.pagesData[1];
      const firstPageBlocks = firstPage?.blocks?.length || 0;

      if (firstPage && (firstPage.isGarbled || firstPage.isScanned)) {
        showToast('Codificación cifrada o imagen detectada. Leyendo texto real con OCR...');
        await this.runOCROnPage(1);
      } else {
        showToast(`✓ PDF cargado (${this.totalPages} pág${this.totalPages > 1 ? 's' : ''}, ${firstPageBlocks} bloques editables en pág. 1).`);
      }
    } catch (err) {
      console.error('Error leyendo PDF:', err);
      alert('No se pudo leer el archivo PDF: ' + err.message);
      this.resetEditor();
    }
  },

  /**
   * Analiza una página del PDF: dimensiones, textos agrupados, gráficos vectoriales e imágenes
   */
  async parsePage(pageNum) {
    const page = await this.pdfDoc.getPage(pageNum);
    const rawViewport = page.getViewport({ scale: 1.0 });
    // Normalizar páginas con UserUnit o escala interna gigante (ej: 12240pt -> 612pt)
    const normScale = rawViewport.width > 1200 ? (612 / rawViewport.width) : 1.0;
    const viewport = page.getViewport({ scale: normScale });
    const widthPt = viewport.width;
    const heightPt = viewport.height;

    // 1. Extraer ítems de texto con estilos y coordenadas
    const textContent = await page.getTextContent();
    const styles = textContent.styles || {};

    // Renderizado de alta nitidez (2.2x sobre tamaño normalizado) para vista previa y OCR preciso
    const tempCanvas = document.createElement('canvas');
    const renderScale = normScale * 2.2;
    const renderVp = page.getViewport({ scale: renderScale });
    tempCanvas.width = Math.ceil(renderVp.width);
    tempCanvas.height = Math.ceil(renderVp.height);
    const tempCtx = tempCanvas.getContext('2d');
    await page.render({ canvasContext: tempCtx, viewport: renderVp }).promise;

    // 2. Extraer trazos vectoriales e imágenes individuales del OperatorList
    const { graphics, images, textColors } = await this.extractOperatorGraphics(page, viewport);

    // 3. Convertir ítems de texto en estructuras uniformes
    const rawItems = [];
    for (let i = 0; i < textContent.items.length; i++) {
      const item = textContent.items[i];
      if (!item.str || item.str.trim() === '') {
        if (!item.str) continue;
      }

      const tx = window.pdfjsLib.Util.transform(viewport.transform, item.transform);
      const x = tx[4];
      const yBaseline = tx[5];
      const fontSize = Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || ((item.height || 10) * normScale);
      const width = (item.width ? item.width * normScale : (item.str.length * fontSize * 0.5));

      const styleObj = styles[item.fontName] || {};
      const fontDesc = `${item.fontName || ''} ${styleObj.fontFamily || ''}`.toLowerCase();

      let fontFamily = 'helvetica';
      if (fontDesc.includes('courier') || fontDesc.includes('mono') || fontDesc.includes('consolas')) {
        fontFamily = 'courier';
      } else if (fontDesc.includes('times') || fontDesc.includes('serif') || fontDesc.includes('garamond') || fontDesc.includes('georgia')) {
        fontFamily = 'times';
      }

      const isBold = /bold|black|heavy|700|800|900|demi|semibold/i.test(fontDesc);
      const isItalic = /italic|oblique/i.test(fontDesc);
      const color = textColors[i] || [17, 17, 17];

      rawItems.push({
        str: item.str,
        x,
        yBaseline,
        yTop: yBaseline - fontSize * 0.85,
        width,
        fontSize,
        fontFamily,
        isBold,
        isItalic,
        color
      });
    }

    // 4. Agrupar ítems contiguos en la misma línea en bloques coherentes editables
    const blocks = this.groupTextItemsIntoBlocks(rawItems, pageNum);

    // Detectar si es un PDF escaneado o si tiene codificación cifrada / sin tabla ToUnicode
    const isScanned = blocks.length === 0 && images.some(img => img.width > widthPt * 0.5 && img.height > heightPt * 0.5);
    const isGarbled = this.isTextGarbled(blocks);

    // Construir fondo limpio SIN texto original (borra fillText/strokeText nativos y limpia glifos residuales)
    const noTextCanvas = document.createElement('canvas');
    noTextCanvas.width = tempCanvas.width;
    noTextCanvas.height = tempCanvas.height;
    const noTextCtx = noTextCanvas.getContext('2d');
    const origFillText = noTextCtx.fillText.bind(noTextCtx);
    const origStrokeText = noTextCtx.strokeText.bind(noTextCtx);
    noTextCtx.fillText = () => {};
    noTextCtx.strokeText = () => {};
    await page.render({ canvasContext: noTextCtx, viewport: renderVp }).promise;
    noTextCtx.fillText = origFillText;
    noTextCtx.strokeText = origStrokeText;

    if (blocks.length > 0) {
      this.eraseResidualGlyphs(noTextCtx, blocks, 2.2);
    }

    this.pagesData[pageNum] = {
      pageNum,
      widthPt,
      heightPt,
      renderScaleToPt: 2.2,
      normScale,
      blocks,
      originalRawBlocks: blocks,
      graphics,
      images,
      isScanned,
      isGarbled,
      ocrCompleted: false,
      bgDataUrl: tempCanvas.toDataURL('image/png'),
      bgNoTextDataUrl: noTextCanvas.toDataURL('image/png')
    };
  },

  /**
   * Borra únicamente los píxeles de texto residuales (glifos vectoriales o escaneo) sobre el canvas limpio
   */
  eraseResidualGlyphs(ctx, blocks, scale) {
    if (!ctx || !blocks || blocks.length === 0) return;
    const w = ctx.canvas.width;
    const h = ctx.canvas.height;

    for (const b of blocks) {
      if (b.isCustom) continue;
      const bx = Math.max(0, Math.floor(b.x * scale) - 1);
      const by = Math.max(0, Math.floor((b.yBaseline - b.fontSize * 0.85) * scale));
      const bw = Math.min(w - bx, Math.ceil(b.width * scale) + 3);
      const bh = Math.min(h - by, Math.ceil(b.fontSize * 1.08 * scale));
      if (bw <= 1 || bh <= 1) continue;

      const imgData = ctx.getImageData(bx, by, bw, bh);
      const data = imgData.data;

      // Detectar si hay tinta oscura dentro del bloque (significa que era glifo vectorial o escaneo)
      let darkCount = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 160 && data[i + 1] < 160 && data[i + 2] < 160 && data[i + 3] > 80) {
          darkCount++;
        }
      }
      if (darkCount === 0) continue;

      // Muestrear color de fondo del borde superior-izquierdo del bloque
      let bgR = 255, bgG = 255, bgB = 255;
      const sampleY = Math.max(0, by - 2);
      const sampleData = ctx.getImageData(bx, sampleY, 1, 1).data;
      if (sampleData[3] > 200 && sampleData[0] > 180 && sampleData[1] > 180 && sampleData[2] > 180) {
        bgR = sampleData[0]; bgG = sampleData[1]; bgB = sampleData[2];
      }

      ctx.fillStyle = `rgb(${bgR}, ${bgG}, ${bgB})`;
      ctx.fillRect(bx, by, bw, bh);
    }
  },

  /**
   * Detecta si el texto extraído tiene codificación cifrada / corrupta (sin tabla ToUnicode)
   */
  isTextGarbled(blocks) {
    if (!blocks || blocks.length === 0) return false;
    const allText = blocks.map(b => b.text).join(' ');
    if (!allText.trim()) return false;

    const badChars = (allText.match(/[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F]/g) || []).length;
    if (badChars / allText.length > 0.02) return true;

    const weirdSymbols = (allText.match(/[!"#$%&'*+<=>?@\\^_`{|}~]/g) || []).length;
    if (weirdSymbols / allText.length > 0.14) return true;

    return false;
  },

  /**
   * Ejecuta lectura visual OCR (Tesseract.js en español) sobre la imagen renderizada de la página
   * para decodificar PDFs cifrados (sin ToUnicode) o escaneados en bloques editables legibles
   */
  async runOCROnPage(pageNum) {
    const pageData = this.pagesData[pageNum];
    if (!pageData) return;

    if (!window.Tesseract) {
      alert('La librería OCR (Tesseract.js) no está cargada.');
      return;
    }

    const ocrBtn = document.getElementById('btn-editor-ocr');
    const scanBanner = document.getElementById('pdf-editor-scan-warning');
    const ocrStatus = document.getElementById('pdf-editor-ocr-status');
    const origBtnHtml = ocrBtn ? ocrBtn.innerHTML : '';

    if (scanBanner) scanBanner.style.display = 'block';
    if (ocrStatus) ocrStatus.textContent = '⏳ Iniciando lectura OCR (0%)...';
    if (ocrBtn) {
      ocrBtn.disabled = true;
      ocrBtn.innerHTML = '⏳ Leyendo OCR...';
    }

    try {
      const worker = await window.Tesseract.createWorker('spa', 1, {
        logger: (m) => {
          if (m.status === 'recognizing text' && ocrStatus) {
            const pct = Math.round((m.progress || 0) * 100);
            ocrStatus.textContent = `⏳ Decodificando texto real: ${pct}%`;
          }
        }
      });

      const { data } = await worker.recognize(pageData.bgDataUrl);
      await worker.terminate();

      const scaleFactor = pageData.renderScaleToPt || 2.2;
      const ocrWords = (data?.words && data.words.length > 0) ? data.words : (data?.lines || []);
      const rawOcrItems = [];

      // Calcular altura representativa por renglón para que todas las palabras de una misma línea tengan el mismo tamaño real
      const wordBoxes = ocrWords
        .map(w => ({
          text: (w.text || '').replace(/\s+/g, ' ').trim(),
          bbox: w.bbox,
          lineBbox: w.line?.bbox || w.bbox
        }))
        .filter(item => item.text.length > 0);

      wordBoxes.forEach((w) => {
        const bbox = w.bbox;
        const x = bbox.x0 / scaleFactor;
        const yTop = bbox.y0 / scaleFactor;
        const width = (bbox.x1 - bbox.x0) / scaleFactor;
        const height = (bbox.y1 - bbox.y0) / scaleFactor;

        // Altura de la línea completa (incluyendo ascendentes/descendentes) para estimar el pt real
        const lineH = ((w.lineBbox.y1 - w.lineBbox.y0) / scaleFactor) || height;
        const estimatedPt = Math.round((Math.max(height, lineH * 0.92) / 0.82) * 2) / 2;

        // Intentar heredar fuente, tamaño exacto y negrita del bloque original en la misma posición
        let fontFamily = 'helvetica';
        let isBold = false;
        let color = [17, 17, 17];
        let fontSize = Math.max(7.5, Math.min(28, estimatedPt));
        const match = (pageData.originalRawBlocks || []).find(ob =>
          Math.abs(ob.yTop - yTop) < Math.max(height, lineH) * 0.9 &&
          ob.x < x + width && (ob.x + ob.width) > x
        );
        if (match) {
          fontFamily = match.fontFamily || 'helvetica';
          isBold = match.isBold || false;
          color = match.color || [17, 17, 17];
          if (match.fontSize >= 5 && match.fontSize <= 40) {
            fontSize = Math.round(match.fontSize * 2) / 2;
          }
        }
        const yBaseline = yTop + fontSize * 0.85;

        rawOcrItems.push({
          str: w.text,
          x,
          yBaseline,
          yTop,
          width: Math.max(width, 6),
          fontSize,
          fontFamily,
          isBold,
          isItalic: false,
          color
        });
      });

      const newBlocks = this.groupTextItemsIntoBlocks(rawOcrItems, pageNum);
      newBlocks.forEach((b, i) => {
        b.id = `p${pageNum}_ocr_${i}`;
        b.originalFontFamily = b.fontFamily;
        b.originalIsBold = b.isBold;
        b.originalFontSize = b.fontSize;
      });

      if (newBlocks.length > 0) {
        // Si el PDF era escaneado o tenía glifos vectoriales, limpiar esos bloques de bgNoTextDataUrl
        if (pageData.bgNoTextDataUrl) {
          await new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
              const c = document.createElement('canvas');
              c.width = img.width;
              c.height = img.height;
              const ctx = c.getContext('2d');
              ctx.drawImage(img, 0, 0);
              this.eraseResidualGlyphs(ctx, newBlocks, scaleFactor);
              pageData.bgNoTextDataUrl = c.toDataURL('image/png');
              resolve();
            };
            img.onerror = resolve;
            img.src = pageData.bgNoTextDataUrl;
          });
        }
        pageData.blocks = newBlocks;
        pageData.isGarbled = false;
        pageData.isScanned = false;
        pageData.ocrCompleted = true;
        if (ocrStatus) ocrStatus.textContent = `✅ Texto decodificado exitosamente (${newBlocks.length} líneas editables).`;
        showToast(`✓ OCR completado: ${newBlocks.length} líneas legibles listas para editar.`);
      } else {
        if (ocrStatus) ocrStatus.textContent = '⚠️ No se reconoció texto legible. Puede usar "+ Agregar Texto".';
      }

      this.renderBlocksSidebar();
      this.renderPreviewOverlay();
    } catch (err) {
      console.error('Error en OCR:', err);
      if (ocrStatus) ocrStatus.textContent = '❌ Error en lectura OCR: ' + err.message;
      alert('No se pudo completar el OCR: ' + err.message);
    } finally {
      if (ocrBtn) {
        ocrBtn.disabled = false;
        ocrBtn.innerHTML = origBtnHtml;
      }
    }
  },

  /**
   * Agrupa fragmentos de texto de PDF.js en líneas o campos editables
   */
  groupTextItemsIntoBlocks(rawItems, pageNum) {
    const nonEmpty = rawItems.filter(it => it.str && it.str.length > 0);
    if (nonEmpty.length === 0) return [];

    // Ordenar de arriba a abajo y de izquierda a derecha
    nonEmpty.sort((a, b) => {
      const yDiff = a.yBaseline - b.yBaseline;
      if (Math.abs(yDiff) > Math.min(a.fontSize, b.fontSize) * 0.45) {
        return yDiff;
      }
      return a.x - b.x;
    });

    const blocks = [];
    let current = null;

    for (const item of nonEmpty) {
      if (!item.str.trim() && !current) continue;

      if (!current) {
        current = {
          id: `p${pageNum}_b${blocks.length}`,
          pageNum,
          text: item.str,
          originalText: item.str,
          x: item.x,
          yBaseline: item.yBaseline,
          yTop: item.yTop,
          width: item.width,
          height: item.fontSize * 1.2,
          fontSize: item.fontSize,
          fontFamily: item.fontFamily,
          isBold: item.isBold,
          isItalic: item.isItalic,
          color: item.color,
          isEdited: false,
          isCustom: false
        };
        continue;
      }

      const sameLine = Math.abs(item.yBaseline - current.yBaseline) <= Math.max(current.fontSize, item.fontSize) * 0.45;
      const currentRight = current.x + current.width;
      const gap = item.x - currentRight;
      const sameStyle = current.fontFamily === item.fontFamily && current.isBold === item.isBold && Math.abs(current.fontSize - item.fontSize) < 2;

      // Si está en la misma línea, muy cerca horizontalmente (misma frase, no columnas distintas) y estilo compatible, fusionar
      const isColonSeparatedLabel = current.text.trim().endsWith(':') && gap > current.fontSize * 0.55;
      if (sameLine && !isColonSeparatedLabel && gap >= -current.fontSize * 0.5 && gap <= current.fontSize * 0.95 && (sameStyle || gap < current.fontSize * 0.45)) {
        const needsSpace = gap > current.fontSize * 0.18 && !current.text.endsWith(' ') && !item.str.startsWith(' ');
        current.text += (needsSpace ? ' ' : '') + item.str;
        current.originalText = current.text;
        current.width = Math.max(current.width, (item.x + item.width) - current.x);
      } else {
        if (current.text.trim()) {
          current.text = current.text.trim();
          current.originalText = current.text;
          blocks.push(current);
        }
        current = {
          id: `p${pageNum}_b${blocks.length}`,
          pageNum,
          text: item.str,
          originalText: item.str,
          x: item.x,
          yBaseline: item.yBaseline,
          yTop: item.yTop,
          width: item.width,
          height: item.fontSize * 1.2,
          fontSize: item.fontSize,
          fontFamily: item.fontFamily,
          isBold: item.isBold,
          isItalic: item.isItalic,
          color: item.color,
          isEdited: false,
          isCustom: false
        };
      }
    }

    if (current && current.text.trim()) {
      current.text = current.text.trim();
      current.originalText = current.text;
      blocks.push(current);
    }

    return blocks;
  },

  /**
   * Extrae trazos vectoriales (líneas, recuadros, fondos) e imágenes individuales
   * para reconstruir el PDF de salida sin convertir la página entera a JPG
   */
  async extractOperatorGraphics(page, viewport) {
    const OPS = window.pdfjsLib.OPS;
    const opList = await page.getOperatorList();
    const graphics = [];
    const images = [];
    const textColors = {};

    const stack = [];
    let state = {
      ctm: [1, 0, 0, 1, 0, 0],
      strokeColor: [0, 0, 0],
      fillColor: [0, 0, 0],
      lineWidth: 1,
      dash: []
    };

    const mulMatrix = (m1, m2) => window.pdfjsLib.Util.transform(m1, m2);
    const applyPoint = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

    const toRgb = (args) => {
      if (!args || args.length === 0) return [0, 0, 0];
      if (args.length === 1) {
        const g = Math.round((args[0] <= 1 ? args[0] * 255 : args[0]));
        return [g, g, g];
      }
      if (args.length >= 3) {
        const r = args[0] <= 1 && args[1] <= 1 && args[2] <= 1 ? Math.round(args[0] * 255) : Math.round(args[0]);
        const g = args[0] <= 1 && args[1] <= 1 && args[2] <= 1 ? Math.round(args[1] * 255) : Math.round(args[1]);
        const b = args[0] <= 1 && args[1] <= 1 && args[2] <= 1 ? Math.round(args[2] * 255) : Math.round(args[2]);
        return [r, g, b];
      }
      return [0, 0, 0];
    };

    let textIdx = 0;

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        stack.push({
          ctm: [...state.ctm],
          strokeColor: [...state.strokeColor],
          fillColor: [...state.fillColor],
          lineWidth: state.lineWidth,
          dash: [...state.dash]
        });
      } else if (fn === OPS.restore) {
        if (stack.length > 0) state = stack.pop();
      } else if (fn === OPS.transform) {
        state.ctm = mulMatrix(state.ctm, args);
      } else if (fn === OPS.setStrokeRGBColor || fn === OPS.setStrokeGray) {
        state.strokeColor = toRgb(args);
      } else if (fn === OPS.setFillRGBColor || fn === OPS.setFillGray) {
        state.fillColor = toRgb(args);
      } else if (fn === OPS.setLineWidth) {
        state.lineWidth = args[0] || 1;
      } else if (fn === OPS.setDash) {
        state.dash = args[0] || [];
      } else if (fn === OPS.showText || fn === OPS.showSpacedText || fn === OPS.nextLineShowText) {
        textColors[textIdx++] = [...state.fillColor];
      } else if (fn === OPS.constructPath) {
        const nextFn = opList.fnArray[i + 1];
        const isStroke = nextFn === OPS.stroke || nextFn === OPS.closeStroke || nextFn === OPS.fillStroke || nextFn === OPS.eoFillStroke || nextFn === OPS.closeFillStroke || nextFn === OPS.closeEOFillStroke;
        const isFill = nextFn === OPS.fill || nextFn === OPS.eoFill || nextFn === OPS.fillStroke || nextFn === OPS.eoFillStroke || nextFn === OPS.closeFillStroke || nextFn === OPS.closeEOFillStroke;

        if (!isStroke && !isFill) continue;

        const subOps = args[0] || [];
        const coords = args[1] || [];
        const fullM = mulMatrix(viewport.transform, state.ctm);
        let cIdx = 0;
        let curX = 0, curY = 0;

        for (let s = 0; s < subOps.length; s++) {
          const sop = subOps[s];
          if (sop === OPS.moveTo) {
            const pt = applyPoint(fullM, coords[cIdx++], coords[cIdx++]);
            curX = pt[0]; curY = pt[1];
          } else if (sop === OPS.lineTo) {
            const pt = applyPoint(fullM, coords[cIdx++], coords[cIdx++]);
            if (isStroke) {
              graphics.push({
                type: 'line',
                x1: curX, y1: curY, x2: pt[0], y2: pt[1],
                color: [...state.strokeColor],
                lineWidth: Math.max(0.4, state.lineWidth * Math.hypot(state.ctm[0], state.ctm[1])),
                dash: [...state.dash]
              });
            }
            curX = pt[0]; curY = pt[1];
          } else if (sop === OPS.curveTo) {
            cIdx += 4;
            const pt = applyPoint(fullM, coords[cIdx++], coords[cIdx++]);
            curX = pt[0]; curY = pt[1];
          } else if (sop === OPS.curveTo2 || sop === OPS.curveTo3) {
            cIdx += 2;
            const pt = applyPoint(fullM, coords[cIdx++], coords[cIdx++]);
            curX = pt[0]; curY = pt[1];
          } else if (sop === OPS.rectangle) {
            const rx = coords[cIdx++];
            const ry = coords[cIdx++];
            const rw = coords[cIdx++];
            const rh = coords[cIdx++];
            const p1 = applyPoint(fullM, rx, ry);
            const p2 = applyPoint(fullM, rx + rw, ry + rh);
            const left = Math.min(p1[0], p2[0]);
            const top = Math.min(p1[1], p2[1]);
            const w = Math.abs(p2[0] - p1[0]);
            const h = Math.abs(p2[1] - p1[1]);

            // Evitar rectángulos blancos gigantes de fondo de toda la hoja
            const isFullWhiteBg = isFill && !isStroke && state.fillColor[0] > 250 && state.fillColor[1] > 250 && state.fillColor[2] > 250 && w > viewport.width * 0.9;
            if (!isFullWhiteBg && w > 0.5 && h > 0.5) {
              graphics.push({
                type: 'rect',
                x: left, y: top, w, h,
                isStroke, isFill,
                strokeColor: [...state.strokeColor],
                fillColor: [...state.fillColor],
                lineWidth: Math.max(0.4, state.lineWidth * Math.hypot(state.ctm[0], state.ctm[1]))
              });
            }
          }
        }
      } else if (fn === OPS.paintImageXObject) {
        const imgName = args[0];
        try {
          const imgObj = page.objs.has(imgName) ? page.objs.get(imgName) : (page.commonObjs.has(imgName) ? page.commonObjs.get(imgName) : null);
          if (imgObj) {
            const fullM = mulMatrix(viewport.transform, state.ctm);
            const p00 = applyPoint(fullM, 0, 0);
            const p11 = applyPoint(fullM, 1, 1);
            const x = Math.min(p00[0], p11[0]);
            const y = Math.min(p00[1], p11[1]);
            const w = Math.abs(p11[0] - p00[0]);
            const h = Math.abs(p11[1] - p00[1]);

            const dataUrl = this.pdfImageToDataUrl(imgObj);
            if (dataUrl && w > 4 && h > 4) {
              images.push({ x, y, width: w, height: h, dataUrl });
            }
          }
        } catch (e) {
          console.warn('No se pudo extraer imagen individual:', imgName, e);
        }
      }
    }

    return { graphics, images, textColors };
  },

  /**
   * Convierte un objeto de imagen de PDF.js (bitmap o buffer RGBA/RGB) a DataURL PNG
   */
  pdfImageToDataUrl(imgObj) {
    try {
      const w = imgObj.width;
      const h = imgObj.height;
      if (!w || !h) return null;

      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');

      if (imgObj.bitmap) {
        ctx.drawImage(imgObj.bitmap, 0, 0, w, h);
        return c.toDataURL('image/png');
      }

      if (imgObj.data) {
        const imgData = ctx.createImageData(w, h);
        const src = imgObj.data;
        const dst = imgData.data;

        if (src.length === w * h * 4) {
          dst.set(src);
        } else if (src.length === w * h * 3) {
          for (let s = 0, d = 0; s < src.length; s += 3, d += 4) {
            dst[d] = src[s];
            dst[d + 1] = src[s + 1];
            dst[d + 2] = src[s + 2];
            dst[d + 3] = 255;
          }
        } else if (src.length === w * h) {
          for (let s = 0, d = 0; s < src.length; s++, d += 4) {
            dst[d] = src[s];
            dst[d + 1] = src[s];
            dst[d + 2] = src[s];
            dst[d + 3] = 255;
          }
        } else {
          return null;
        }

        ctx.putImageData(imgData, 0, 0);
        return c.toDataURL('image/png');
      }
    } catch (e) {
      return null;
    }
    return null;
  },

  /**
   * Renderiza la página activa en el visor y actualiza la barra lateral de campos
   */
  async renderActivePage() {
    const pageData = this.pagesData[this.currentPage];
    if (!pageData) return;

    const pageInd = document.getElementById('pdf-editor-page-indicator');
    if (pageInd) pageInd.textContent = `Página ${this.currentPage} de ${this.totalPages}`;

    // Aviso si el PDF subido era cifrado o una foto escaneada
    const scanBanner = document.getElementById('pdf-editor-scan-warning');
    const ocrStatus = document.getElementById('pdf-editor-ocr-status');
    if (scanBanner) {
      scanBanner.style.display = (pageData.isScanned || pageData.isGarbled || pageData.ocrCompleted) ? 'block' : 'none';
      if (ocrStatus && pageData.ocrCompleted) {
        ocrStatus.textContent = `✅ Texto decodificado exitosamente (${pageData.blocks.length} líneas editables).`;
      } else if (ocrStatus && !pageData.ocrCompleted) {
        ocrStatus.textContent = '';
      }
    }

    this.renderBlocksSidebar();
    this.renderPreviewOverlay();
    this.updatePreviewZoom();

    if ((pageData.isGarbled || pageData.isScanned) && !pageData.ocrCompleted && this.currentPage > 1) {
      await this.runOCROnPage(this.currentPage);
    }
  },

  /**
   * Dibuja los bloques editables en el panel izquierdo
   */
  renderBlocksSidebar() {
    const listEl = document.getElementById('pdf-editor-blocks-list');
    const pageData = this.pagesData[this.currentPage];
    if (!listEl || !pageData) return;

    const blocks = pageData.blocks.filter(b => {
      if (this.showOnlyEdited && !b.isEdited && !b.isCustom) return false;
      if (this.searchQuery) {
        return b.text.toLowerCase().includes(this.searchQuery) || b.originalText.toLowerCase().includes(this.searchQuery);
      }
      return true;
    });

    const countBadge = document.getElementById('pdf-editor-blocks-count');
    if (countBadge) {
      const editedTotal = Object.values(this.pagesData).reduce((acc, p) => acc + p.blocks.filter(b => b.isEdited || b.isCustom).length, 0);
      countBadge.textContent = `${pageData.blocks.length} campos en pág. ${this.currentPage} • ${editedTotal} editados`;
    }

    if (blocks.length === 0) {
      listEl.innerHTML = `
        <div style="padding: 20px; text-align: center; color: #64748b; font-size: 13px;">
          ${pageData.blocks.length === 0
            ? 'No se detectó texto nativo en esta página. Use <strong>"+ Agregar Texto"</strong> para escribir encima.'
            : 'Ningún texto coincide con su búsqueda.'}
        </div>
      `;
      return;
    }

    listEl.innerHTML = blocks.map((b, idx) => {
      const isSelected = b.id === this.selectedBlockId;
      const borderStyle = isSelected ? '2px solid #0284c7' : (b.isEdited ? '1.5px solid #16a34a' : '1px solid #cbd5e1');
      const bgStyle = isSelected ? '#f0f9ff' : (b.isEdited ? '#f0fdf4' : '#ffffff');

      return `
        <div class="pdf-block-card" data-block-id="${b.id}" style="border: ${borderStyle}; background: ${bgStyle}; border-radius: 6px; padding: 8px 10px; margin-bottom: 8px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
            <span style="font-size: 10.5px; font-weight: 700; color: ${b.isEdited ? '#15803d' : '#64748b'};">
              #${idx + 1} ${b.isCustom ? '• Nuevo' : (b.isEdited ? '• Editado ✓' : `• ${b.fontFamily.toUpperCase()} ${Math.round(b.fontSize)}pt`)}
            </span>
            <div style="display: flex; gap: 4px; align-items: center;">
              <select data-action="font-family" data-id="${b.id}" title="Tipo de fuente" style="font-size: 10.5px; padding: 1px 2px; border: 1px solid #cbd5e1; border-radius: 3px; background: #fff;">
                <option value="helvetica" ${b.fontFamily === 'helvetica' ? 'selected' : ''}>Arial</option>
                <option value="times" ${b.fontFamily === 'times' ? 'selected' : ''}>Times</option>
                <option value="courier" ${b.fontFamily === 'courier' ? 'selected' : ''}>Courier</option>
              </select>
              <button type="button" class="btn-block-bold ${b.isBold ? 'active' : ''}" data-action="toggle-bold" data-id="${b.id}" title="Negrita" style="font-weight: 800; font-size: 11px; padding: 1px 6px; border: 1px solid #cbd5e1; border-radius: 3px; cursor: pointer; background: ${b.isBold ? '#0284c7' : '#fff'}; color: ${b.isBold ? '#fff' : '#334155'};">B</button>
              <input type="number" value="${+b.fontSize.toFixed(1)}" step="0.5" min="5" max="72" data-action="font-size" data-id="${b.id}" title="Tamaño de letra (pt)" style="width: 44px; font-size: 11px; padding: 1px 3px; border: 1px solid #cbd5e1; border-radius: 3px;">
              <button type="button" data-action="apply" data-id="${b.id}" title="Confirmar / Aplicar cambio (Plumilla)" style="font-size: 11px; padding: 1px 6px; border: 1px solid #16a34a; background: #dcfce7; color: #15803d; border-radius: 3px; cursor: pointer; font-weight: 700;">✒️</button>
              ${!b.isCustom ? `<button type="button" data-action="reset" data-id="${b.id}" title="Deshacer cambio y restaurar original" style="font-size: 11px; padding: 1px 6px; border: 1px solid #f59e0b; background: #fef3c7; color: #b45309; border-radius: 3px; cursor: pointer; font-weight: 700;">↩️</button>` : `<button type="button" data-action="delete" data-id="${b.id}" title="Eliminar bloque" style="font-size: 11px; padding: 1px 6px; border: 1px solid #fca5a5; background: #fef2f2; color: #b91c1c; border-radius: 3px; cursor: pointer;">✕</button>`}
            </div>
          </div>
          <textarea class="pdf-block-input form-control" data-id="${b.id}" rows="${b.text.length > 65 ? 2 : 1}" style="font-size: 12.5px; padding: 5px 8px; resize: vertical;">${this.escapeHtml(b.text)}</textarea>
        </div>
      `;
    }).join('');

    // Vincular eventos en los inputs de bloques
    listEl.querySelectorAll('.pdf-block-input').forEach(ta => {
      ta.addEventListener('focus', () => {
        const block = pageData.blocks.find(b => b.id === ta.dataset.id);
        if (block && block._snapshotBeforeFocus === undefined) {
          block._snapshotBeforeFocus = { text: block.text, isBold: block.isBold, fontSize: block.fontSize, isEdited: block.isEdited };
        }
        this.selectBlock(ta.dataset.id, false);
      });
      ta.addEventListener('input', (e) => {
        const block = pageData.blocks.find(b => b.id === ta.dataset.id);
        if (!block) return;
        block.text = e.target.value;
        block.isEdited = block.text !== block.originalText;
        this.renderPreviewOverlay();
        const card = ta.closest('.pdf-block-card');
        if (card) {
          card.style.border = block.isEdited ? '1.5px solid #16a34a' : '2px solid #0284c7';
          card.style.background = block.isEdited ? '#f0fdf4' : '#f0f9ff';
        }
      });
      ta.addEventListener('blur', () => {
        const block = pageData.blocks.find(b => b.id === ta.dataset.id);
        if (block && block._snapshotBeforeFocus) {
          if (block._snapshotBeforeFocus.text !== block.text) {
            this.pushUndo(block, block._snapshotBeforeFocus);
          }
          delete block._snapshotBeforeFocus;
        }
      });
    });

    listEl.querySelectorAll('[data-action]').forEach(btn => {
      const action = btn.dataset.action;
      const id = btn.dataset.id;
      const block = pageData.blocks.find(b => b.id === id);
      if (!block) return;

      if (action === 'font-family') {
        btn.addEventListener('change', (e) => {
          this.pushUndo(block);
          block.fontFamily = e.target.value;
          block.isEdited = true;
          this.renderBlocksSidebar();
          this.renderPreviewOverlay();
        });
      } else if (action === 'toggle-bold') {
        btn.addEventListener('click', () => {
          this.pushUndo(block);
          block.isBold = !block.isBold;
          block.isEdited = true;
          this.renderBlocksSidebar();
          this.renderPreviewOverlay();
        });
      } else if (action === 'font-size') {
        btn.addEventListener('input', (e) => {
          const val = parseFloat(e.target.value);
          if (!isNaN(val) && val >= 5 && val <= 72) {
            this.pushUndo(block);
            block.fontSize = val;
            block.isEdited = true;
            this.renderPreviewOverlay();
          }
        });
      } else if (action === 'apply') {
        btn.addEventListener('click', () => {
          const ta = listEl.querySelector(`.pdf-block-input[data-id="${id}"]`);
          if (ta && ta.value !== block.text) {
            this.pushUndo(block);
            block.text = ta.value;
          }
          block.isEdited = block.text !== block.originalText || block.isCustom || block.fontFamily !== block.originalFontFamily || block.isBold !== block.originalIsBold || block.fontSize !== block.originalFontSize;
          this.selectedBlockId = null;
          this.renderBlocksSidebar();
          this.renderPreviewOverlay();
          showToast('✒️ Cambio aplicado al documento.');
        });
      } else if (action === 'reset') {
        btn.addEventListener('click', () => {
          this.pushUndo(block);
          block.text = block.originalText;
          if (block.originalFontFamily) block.fontFamily = block.originalFontFamily;
          if (block.originalIsBold !== undefined) block.isBold = block.originalIsBold;
          if (block.originalFontSize !== undefined) block.fontSize = block.originalFontSize;
          block.isEdited = false;
          this.selectedBlockId = null;
          this.renderBlocksSidebar();
          this.renderPreviewOverlay();
          showToast('↩️ Campo restaurado al texto original.');
        });
      } else if (action === 'delete') {
        btn.addEventListener('click', () => {
          this.undoStack.push({ type: 'delete', pageNum: this.currentPage, block: { ...block } });
          pageData.blocks = pageData.blocks.filter(b => b.id !== id);
          if (this.selectedBlockId === id) this.selectedBlockId = null;
          this.renderBlocksSidebar();
          this.renderPreviewOverlay();
        });
      }
    });
  },

  /**
   * Guarda un estado previo en la pila de deshacer
   */
  pushUndo(block, customSnapshot = null) {
    const snap = customSnapshot || {
      text: block.text,
      isBold: block.isBold,
      fontSize: block.fontSize,
      isEdited: block.isEdited
    };
    this.undoStack.push({
      type: 'modify',
      pageNum: block.pageNum,
      blockId: block.id,
      snapshot: snap
    });
    if (this.undoStack.length > 50) this.undoStack.shift();
  },

  /**
   * Deshace el último cambio realizado en el editor
   */
  undoLastChange() {
    if (!this.undoStack || this.undoStack.length === 0) {
      showToast('No hay cambios recientes para deshacer.');
      return;
    }

    const last = this.undoStack.pop();
    const pageData = this.pagesData[last.pageNum];
    if (!pageData) return;

    if (last.type === 'delete') {
      pageData.blocks.unshift(last.block);
      this.selectedBlockId = last.block.id;
    } else if (last.type === 'modify') {
      const target = pageData.blocks.find(b => b.id === last.blockId);
      if (target && last.snapshot) {
        target.text = last.snapshot.text;
        target.isBold = last.snapshot.isBold;
        target.fontSize = last.snapshot.fontSize;
        target.isEdited = last.snapshot.isEdited;
        this.selectedBlockId = target.id;
      }
    }

    if (this.currentPage !== last.pageNum) {
      this.currentPage = last.pageNum;
      this.renderActivePage();
    } else {
      this.renderBlocksSidebar();
      this.renderPreviewOverlay();
    }
    showToast('↩️ Último cambio deshecho.');
  },

  /**
   * Selecciona un bloque y hace scroll hasta él
   */
  selectBlock(blockId, scrollToSidebar = true) {
    this.selectedBlockId = blockId;
    if (scrollToSidebar) {
      this.renderBlocksSidebar();
      const targetTa = document.querySelector(`.pdf-block-input[data-id="${blockId}"]`);
      if (targetTa) {
        targetTa.scrollIntoView({ behavior: 'smooth', block: 'center' });
        targetTa.focus();
      }
    }
    this.renderPreviewOverlay();
  },

  /**
   * Renderiza la página visual a la derecha con los bloques interactivos y cambios en tiempo real
   */
  renderPreviewOverlay() {
    const stage = document.getElementById('pdf-editor-page-stage');
    const pageData = this.pagesData[this.currentPage];
    if (!stage || !pageData) return;

    const displayScale = 1.25;
    const wPx = pageData.widthPt * displayScale;
    const hPx = pageData.heightPt * displayScale;

    stage.style.width = `${wPx}px`;
    stage.style.height = `${hPx}px`;
    stage.style.position = 'relative';
    stage.style.backgroundImage = `url(${pageData.bgNoTextDataUrl || pageData.bgDataUrl})`;
    stage.style.backgroundSize = '100% 100%';
    stage.style.backgroundColor = '#ffffff';
    stage.style.boxShadow = '0 10px 30px rgba(0,0,0,0.3)';

    const overlaysHtml = pageData.blocks.map(b => {
      const left = b.x * displayScale;
      const top = (b.yBaseline - b.fontSize * 0.88) * displayScale;
      const width = Math.max(b.width * displayScale, 20);
      const height = Math.max(b.fontSize * 1.15 * displayScale, 11);
      const fontCss = b.fontFamily === 'courier' ? '"Courier New", Courier, monospace' : (b.fontFamily === 'times' ? '"Times New Roman", Times, serif' : 'Arial, Helvetica, sans-serif');
      const colorCss = `rgb(${b.color[0]}, ${b.color[1]}, ${b.color[2]})`;
      const isSelected = b.id === this.selectedBlockId;

      return `<div class="pdf-overlay-item ${b.isEdited ? 'edited' : ''} ${isSelected ? 'active' : ''}" data-id="${b.id}" title="Clic para editar: ${this.escapeHtml(b.text.slice(0, 40))}" style="position: absolute; left: ${left}px; top: ${top}px; min-width: ${width}px; height: ${height}px; display: flex; align-items: center; background: ${isSelected ? 'rgba(2, 132, 199, 0.08)' : 'transparent'}; color: ${colorCss}; font-family: ${fontCss}; font-size: ${b.fontSize * displayScale}px; font-weight: ${b.isBold ? 'bold' : 'normal'}; font-style: ${b.isItalic ? 'italic' : 'normal'}; line-height: 1; white-space: nowrap; padding: 0; cursor: pointer; overflow: visible; outline: ${isSelected ? '1.5px solid #0284c7' : 'none'}; z-index: ${isSelected ? 20 : 10};">${this.escapeHtml(b.text)}</div>`;
    }).join('');

    stage.innerHTML = overlaysHtml;

    stage.querySelectorAll('.pdf-overlay-item').forEach(el => {
      el.addEventListener('click', () => {
        this.selectBlock(el.dataset.id, true);
      });
    });
  },

  /**
   * Permite añadir un bloque de texto libre en la página actual
   */
  addCustomTextBlock() {
    const pageData = this.pagesData[this.currentPage];
    if (!pageData) return;

    const newId = `p${this.currentPage}_custom_${Date.now()}`;
    const newBlock = {
      id: newId,
      pageNum: this.currentPage,
      text: 'NUEVO TEXTO EDITABLE',
      originalText: '',
      x: 60,
      yBaseline: 120,
      yTop: 108,
      width: 200,
      height: 14,
      fontSize: 11,
      fontFamily: 'helvetica',
      isBold: false,
      isItalic: false,
      color: [17, 17, 17],
      isEdited: true,
      isCustom: true
    };

    pageData.blocks.unshift(newBlock);
    this.selectedBlockId = newId;
    this.renderBlocksSidebar();
    this.renderPreviewOverlay();
    showToast('Nuevo bloque de texto agregado. Edítelo en el panel izquierdo.');
  },

  updatePreviewZoom() {
    const stage = document.getElementById('pdf-editor-page-stage');
    const zoomDisplay = document.getElementById('pdf-editor-zoom-display');
    if (stage) {
      stage.style.transform = `scale(${this.zoomLevel})`;
      stage.style.transformOrigin = 'top center';
    }
    if (zoomDisplay) {
      zoomDisplay.textContent = `${Math.round(this.zoomLevel * 100)}%`;
    }
  },

  /**
   * Exporta el PDF editado como un PDF LEGÍTIMO 100% VECTORIAL Y BASADO EN TEXTO NATIVO
   * (Sin rasterizar la página completa a JPG, manteniendo capa de texto limpia y seleccionable)
   */
  async exportLegitimatePDF() {
    if (!this.pdfDoc || this.totalPages === 0) {
      alert('Primero debe subir un archivo PDF.');
      return;
    }

    const { jsPDF } = window.jspdf || {};
    if (!jsPDF) {
      alert('La librería jsPDF no está disponible.');
      return;
    }

    const btn = document.getElementById('btn-editor-download');
    const origLabel = btn ? btn.innerHTML : '';
    if (btn) btn.innerHTML = '⌛ Generando PDF legítimo...';

    try {
      const p1 = this.pagesData[1];
      const pdf = new jsPDF({
        orientation: p1.widthPt > p1.heightPt ? 'landscape' : 'portrait',
        unit: 'pt',
        format: [p1.widthPt, p1.heightPt],
        compress: true
      });

      pdf.setProperties({
        title: `${this.originalFileName} - Editado`,
        creator: 'Creador CC — Editor Universal de PDF Vectorial'
      });

      for (let p = 1; p <= this.totalPages; p++) {
        const pageData = this.pagesData[p];
        if (p > 1) {
          pdf.addPage([pageData.widthPt, pageData.heightPt], pageData.widthPt > pageData.heightPt ? 'landscape' : 'portrait');
        }

        // 1. Insertar imágenes individuales extraídas (únicamente logos/sellos o escaneo original)
        for (const img of pageData.images) {
          try {
            pdf.addImage(img.dataUrl, 'PNG', img.x, img.y, img.width, img.height, undefined, 'FAST');
          } catch (e) {
            console.warn('Error insertando imagen en PDF:', e);
          }
        }

        // 2. Dibujar trazos vectoriales nativos (líneas, bordes de tablas, recuadros)
        for (const g of pageData.graphics) {
          if (g.type === 'line') {
            pdf.setDrawColor(g.color[0], g.color[1], g.color[2]);
            pdf.setLineWidth(g.lineWidth || 0.7);
            if (g.dash && g.dash.length >= 2) {
              pdf.setLineDashPattern(g.dash, 0);
            } else {
              pdf.setLineDashPattern([], 0);
            }
            pdf.line(g.x1, g.y1, g.x2, g.y2);
          } else if (g.type === 'rect') {
            pdf.setLineDashPattern([], 0);
            let mode = 'S';
            if (g.isFill && g.isStroke) mode = 'FD';
            else if (g.isFill) mode = 'F';

            if (g.isFill) pdf.setFillColor(g.fillColor[0], g.fillColor[1], g.fillColor[2]);
            if (g.isStroke) {
              pdf.setDrawColor(g.strokeColor[0], g.strokeColor[1], g.strokeColor[2]);
              pdf.setLineWidth(g.lineWidth || 0.7);
            }
            pdf.rect(g.x, g.y, g.w, g.h, mode);
          }
        }
        pdf.setLineDashPattern([], 0);

        // 3. Escribir TODOS los bloques de texto como texto vectorial nativo (BT ... Tj ... ET)
        for (const b of pageData.blocks) {
          if (!b.text || !b.text.trim()) continue;

          const style = b.isBold && b.isItalic ? 'bolditalic' : (b.isBold ? 'bold' : (b.isItalic ? 'italic' : 'normal'));
          pdf.setFont(b.fontFamily || 'helvetica', style);
          pdf.setFontSize(b.fontSize || 10);
          pdf.setTextColor(b.color[0] ?? 17, b.color[1] ?? 17, b.color[2] ?? 17);

          const lines = String(b.text).split('\n');
          const lineHeight = (b.fontSize || 10) * 1.2;
          lines.forEach((line, lIdx) => {
            pdf.text(line, b.x, b.yBaseline + lIdx * lineHeight);
          });
        }
      }

      const outName = `${this.originalFileName}_EDITADO.pdf`;
      pdf.save(outName);
      showToast(`✓ PDF legítimo de texto "${outName}" descargado exitosamente.`);
    } catch (err) {
      console.error('Error exportando PDF editado:', err);
      alert('Ocurrió un error al exportar el PDF: ' + err.message);
    } finally {
      if (btn) btn.innerHTML = origLabel;
    }
  },

  escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
};

if (typeof window !== 'undefined') window.PDFEditorManager = PDFEditorManager;
