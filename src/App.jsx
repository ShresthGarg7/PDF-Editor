import React, { useState, useEffect, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, rgb, degrees, StandardFonts, PDFRawStream, PDFName, PDFArray, PDFStream, decodePDFRawStream } from 'pdf-lib';
import { createWorker } from 'tesseract.js';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  Upload, FileText, Download, RotateCw, ZoomIn, ZoomOut, Maximize2, 
  Trash2, MoveUp, MoveDown, Plus, Edit, Check, Type, Eye, EyeOff, 
  Loader2, AlertCircle, Sparkles, Sliders, Settings, Info, Search, 
  Sun, Moon, Copy, ChevronLeft, ChevronRight, HelpCircle
} from 'lucide-react';

// Configure PDF.js Worker
pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://unpkg.com/pdfjs-dist@6.0.227/build/pdf.worker.min.mjs';

// PDF Content Stream Tokenizer
const tokenizeContentStream = (bytes) => {
  const tokens = [];
  let i = 0;
  const len = bytes.length;
  
  const peekNextChar = () => (i < len ? String.fromCharCode(bytes[i]) : null);
  
  while (i < len) {
    const c = peekNextChar();
    if (c === null) break;
    
    // Skip whitespace
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    
    // Handle comments
    if (c === '%') {
      while (i < len && bytes[i] !== 10 && bytes[i] !== 13) {
        i++;
      }
      continue;
    }
    
    // Handle Dictionary or Hex String
    if (c === '<') {
      i++;
      if (i < len && String.fromCharCode(bytes[i]) === '<') {
        i++;
        tokens.push({ type: 'dict_start', value: '<<' });
      } else {
        // Hex string
        let hexVal = '';
        while (i < len) {
          const hc = String.fromCharCode(bytes[i++]);
          if (hc === '>') break;
          hexVal += hc;
        }
        tokens.push({ type: 'hex_string', value: hexVal });
      }
      continue;
    }
    
    if (c === '>') {
      i++;
      if (i < len && String.fromCharCode(bytes[i]) === '>') {
        i++;
        tokens.push({ type: 'dict_end', value: '>>' });
      }
      continue;
    }
    
    // Handle Array
    if (c === '[') {
      i++;
      tokens.push({ type: 'array_start', value: '[' });
      continue;
    }
    
    if (c === ']') {
      i++;
      tokens.push({ type: 'array_end', value: ']' });
      continue;
    }
    
    // Handle String (with parenthesis nesting support)
    if (c === '(') {
      i++;
      let strVal = '';
      let parenCount = 1;
      while (i < len) {
        const sc = String.fromCharCode(bytes[i++]);
        if (sc === '(') {
          parenCount++;
          strVal += sc;
        } else if (sc === ')') {
          parenCount--;
          if (parenCount === 0) break;
          strVal += sc;
        } else if (sc === '\\') {
          if (i < len) {
            const esc = String.fromCharCode(bytes[i++]);
            if (esc === '(' || esc === ')' || esc === '\\') {
              strVal += esc;
            } else {
              strVal += '\\' + esc;
            }
          }
        } else {
          strVal += sc;
        }
      }
      tokens.push({ type: 'string', value: strVal });
      continue;
    }
    
    // Handle Name
    if (c === '/') {
      i++;
      let nameVal = '';
      while (i < len) {
        const nc = String.fromCharCode(bytes[i]);
        if (/\s|[\(\)\[\]\<\>\/\%]/.test(nc)) break;
        nameVal += nc;
        i++;
      }
      tokens.push({ type: 'name', value: nameVal });
      continue;
    }
    
    // Handle Number or Operator
    let val = '';
    while (i < len) {
      const nc = String.fromCharCode(bytes[i]);
      if (/\s|[\(\)\[\]\<\>\/\%]/.test(nc)) break;
      val += nc;
      i++;
    }
    
    if (/^-?\d+(\.\d+)?$/.test(val)) {
      tokens.push({ type: 'number', value: parseFloat(val) });
    } else {
      tokens.push({ type: 'operator', value: val });
    }
  }
  
  return tokens;
};

// Decode string/hex tokens to UTF-8/Unicode
const decodeTokenText = (token) => {
  if (!token) return '';
  if (token.type === 'string') {
    return token.value;
  }
  if (token.type === 'hex_string') {
    const hex = token.value.trim();
    if (hex.length >= 4 && hex.startsWith('00')) {
      let str = '';
      for (let i = 0; i < hex.length; i += 4) {
        const code = parseInt(hex.substr(i, 4), 16);
        if (!isNaN(code)) str += String.fromCharCode(code);
      }
      return str;
    } else {
      let str = '';
      for (let i = 0; i < hex.length; i += 2) {
        const code = parseInt(hex.substr(i, 2), 16);
        if (!isNaN(code)) str += String.fromCharCode(code);
      }
      return str;
    }
  }
  return '';
};

// Parse operators into Tj/TJ text operations
const parseTextOperations = (tokens) => {
  const operations = [];
  let currentFont = '';
  let currentFontSize = 0;
  
  for (let idx = 0; idx < tokens.length; idx++) {
    const token = tokens[idx];
    
    if (token.type === 'operator') {
      if (token.value === 'Tf') {
        const sizeToken = tokens[idx - 1];
        const fontToken = tokens[idx - 2];
        if (fontToken && fontToken.type === 'name' && sizeToken && sizeToken.type === 'number') {
          currentFont = fontToken.value;
          currentFontSize = sizeToken.value;
        }
      } else if (token.value === 'Tj' || token.value === '\'') {
        const textToken = tokens[idx - 1];
        if (textToken) {
          operations.push({
            type: 'Tj',
            operatorIndex: idx,
            textToken,
            font: currentFont,
            fontSize: currentFontSize,
          });
        }
      } else if (token.value === 'TJ') {
        let arrayStartIdx = idx - 1;
        let depth = 0;
        while (arrayStartIdx >= 0) {
          const at = tokens[arrayStartIdx];
          if (at.type === 'array_end') depth++;
          else if (at.type === 'array_start') {
            depth--;
            if (depth === 0) break;
          }
          arrayStartIdx--;
        }
        
        if (arrayStartIdx >= 0) {
          const arrayElements = tokens.slice(arrayStartIdx + 1, idx - 1);
          operations.push({
            type: 'TJ',
            arrayStartTokenIndex: arrayStartIdx,
            arrayEndTokenIndex: idx - 1,
            operatorIndex: idx,
            elements: arrayElements,
            font: currentFont,
            fontSize: currentFontSize,
          });
        }
      }
    }
  }
  
  return operations;
};

// Serialize tokens back to stream bytes
const serializeTokens = (tokens) => {
  let parts = [];
  for (const t of tokens) {
    if (t.type === 'operator') {
      parts.push(t.value);
    } else if (t.type === 'string') {
      const escaped = t.value.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
      parts.push(`(${escaped})`);
    } else if (t.type === 'hex_string') {
      parts.push(`<${t.value}>`);
    } else if (t.type === 'number') {
      parts.push(t.value.toString());
    } else if (t.type === 'name') {
      parts.push(`/${t.value}`);
    } else if (t.type === 'dict_start') {
      parts.push('<<');
    } else if (t.type === 'dict_end') {
      parts.push('>>');
    } else if (t.type === 'array_start') {
      parts.push('[');
    } else if (t.type === 'array_end') {
      parts.push(']');
    }
  }
  const contentStr = parts.join(' ');
  const bytes = new Uint8Array(contentStr.length);
  for (let i = 0; i < contentStr.length; i++) {
    bytes[i] = contentStr.charCodeAt(i);
  }
  return bytes;
};

function App() {
  // App states
  const [darkMode, setDarkMode] = useState(true);
  const [pdfFile, setPdfFile] = useState(null);
  const [pdfName, setPdfName] = useState("");
  const [pdfDoc, setPdfDoc] = useState(null);
  const [pages, setPages] = useState([]);
  const [activePageNum, setActivePageNum] = useState(1);
  const [zoom, setZoom] = useState(1.0);
  const [tool, setTool] = useState("select"); // "select" or "add-text"
  
  // Selection and editing states
  const [selectedItemId, setSelectedItemId] = useState(null);
  const [editingItemId, setEditingItemId] = useState(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [searchMatches, setSearchMatches] = useState([]);
  const [currentSearchIdx, setCurrentSearchIdx] = useState(-1);
  
  // OCR states
  const [isScannedPDF, setIsScannedPDF] = useState(false);
  const [ocrReviewMode, setOcrReviewMode] = useState(false);
  const [ocrGlobalProgress, setOcrGlobalProgress] = useState(0);
  const [ocrStatusText, setOcrStatusText] = useState("");
  const [isProcessingOcrGlobal, setIsProcessingOcrGlobal] = useState(false);

  // Refs
  const fileInputRef = useRef(null);
  const originalPdfBytesRef = useRef(null);
  const workspaceContainerRef = useRef(null);
  const canvasRef = useRef(null);
  const pdfDocumentRef = useRef(null);
  const activeRenderTaskRef = useRef(null);

  // Drag and drop states
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  // Notification Toast state
  const [toast, setToast] = useState(null);

  const showToast = (message, type = "info") => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  };

  // Toggle dark/light theme
  useEffect(() => {
    const root = window.document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [darkMode]);

  // Handle PDF upload
  const handleFileUpload = async (file) => {
    if (!file || file.type !== "application/pdf") {
      showToast("Please select a valid PDF file.", "error");
      return;
    }

    try {
      setPdfFile(file); // Set file immediately to transition UI to editor view
      setPdfName(file.name);
      setPages([]);
      setActivePageNum(1);
      setZoom(1.0);
      setSelectedItemId(null);
      setEditingItemId(null);
      setIsScannedPDF(false);
      
      const reader = new FileReader();
      reader.onload = async (e) => {
        const arrayBuffer = e.target.result;
        originalPdfBytesRef.current = arrayBuffer;
        
        try {
          const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer.slice(0) });
          const doc = await loadingTask.promise;
          pdfDocumentRef.current = doc;
          setPdfDoc(doc);
          
          showToast(`PDF loaded successfully: ${doc.numPages} page(s).`, "success");
          
          // Initialise pages metadata placeholders
          const initialPages = Array.from({ length: doc.numPages }, (_, i) => ({
            pageNumber: i + 1,
            originalPageIndex: i,
            width: 612, // Default Letter width
            height: 792, // Default Letter height
            rotation: 0,
            isScanned: false,
            ocrProcessed: false,
            isProcessingOcr: false,
            ocrProgress: 0,
            textItems: [],
            isLoaded: false,
            thumbnailUrl: null,
            isBlank: false,
          }));
          
          setPages(initialPages);
          
          // Start page 1 extraction immediately
          await loadPageData(1, doc);
          
          // Start background loading of all other pages
          loadRemainingPagesInBackground(doc);
        } catch (err) {
          console.error("Error parsing PDF document:", err);
          showToast("Error parsing PDF. The file might be corrupted.", "error");
          setPdfFile(null); // Reset UI back to upload on parse error
        }
      };
      reader.readAsArrayBuffer(file);
    } catch (err) {
      console.error(err);
      showToast("Error reading file.", "error");
      setPdfFile(null);
    }
  };

  // Background page loading queue to optimize 100+ pages performance securely without state race conditions
  const loadRemainingPagesInBackground = async (doc) => {
    for (let pNum = 2; pNum <= doc.numPages; pNum++) {
      // Small pause to keep browser responsive
      await new Promise(resolve => setTimeout(resolve, 80));
      if (pdfDocumentRef.current !== doc) break; // Abort if user uploaded a different document in the meantime
      
      try {
        await loadPageData(pNum, doc);
      } catch (err) {
        console.warn(`Failed to load text layer for page ${pNum} in background`, err);
      }
    }
  };

  // Load text elements and actual dimensions for a specific page safely using functional updater
  const loadPageData = async (pageNumber, docInstance) => {
    const doc = docInstance || pdfDocumentRef.current;
    if (!doc) return;

    try {
      const page = await doc.getPage(pageNumber);
      // Create viewport with default page rotation to ensure coordinates are mapped correctly
      const viewport = page.getViewport({ scale: 1.0, rotation: page.rotate || 0 });
      const textContent = await page.getTextContent();
      
      // 1. Extract content streams text operations using pdf-lib
      let operations = [];
      if (originalPdfBytesRef.current) {
        try {
          const originalPdfDoc = await PDFDocument.load(originalPdfBytesRef.current.slice(0));
          const pdfLibPage = originalPdfDoc.getPage(pageNumber - 1);
          const pageLeaf = pdfLibPage.node;
          const contentsRef = pageLeaf.get(PDFName.of('Contents'));
          
          if (contentsRef) {
            const context = pageLeaf.context;
            const contents = context.lookup(contentsRef);
            
            const extractOpsFromStream = (stream, streamIndex) => {
              let bytes;
              if (stream instanceof PDFRawStream) {
                bytes = decodePDFRawStream(stream).decode();
              } else if (typeof stream.getUnencodedContents === "function") {
                bytes = stream.getUnencodedContents();
              } else if (typeof stream.getContents === "function") {
                bytes = stream.getContents();
              } else {
                return [];
              }
              const tokens = tokenizeContentStream(bytes);
              const ops = parseTextOperations(tokens);
              
              return ops.map(op => {
                let opText = "";
                if (op.type === 'Tj') {
                  opText = decodeTokenText(op.textToken);
                } else if (op.type === 'TJ') {
                  opText = op.elements
                    .filter(el => el.type === 'string' || el.type === 'hex_string')
                    .map(el => decodeTokenText(el))
                    .join('');
                }
                return {
                  streamIndex,
                  opIndex: op.operatorIndex,
                  op,
                  text: opText
                };
              });
            };

            if (contents instanceof PDFArray) {
              for (let i = 0; i < contents.size(); i++) {
                const ref = contents.get(i);
                const stream = context.lookup(ref);
                if (stream instanceof PDFStream) {
                  operations = operations.concat(extractOpsFromStream(stream, i));
                }
              }
            } else if (contents instanceof PDFStream) {
              operations = operations.concat(extractOpsFromStream(contents, -1));
            }
          }
        } catch (err) {
          console.warn("Could not parse page content streams for true text mapping", err);
        }
      }

      // 2. Map raw textContent items to parsed content stream operators
      const mappedRawItems = textContent.items.map(item => {
        const itemText = item.str.trim();
        if (!itemText) return item;
        
        let bestMatch = null;
        for (let i = 0; i < operations.length; i++) {
          const op = operations[i];
          if (!op.matched && op.text.trim() && 
              (op.text.includes(itemText) || itemText.includes(op.text))) {
            bestMatch = op;
            op.matched = true;
            break;
          }
        }
        
        if (bestMatch) {
          return {
            ...item,
            contentStreamRefs: [{
              streamIndex: bestMatch.streamIndex,
              opIndex: bestMatch.opIndex,
              op: bestMatch.op
            }]
          };
        }
        return item;
      });

      // 3. Merge adjacent characters into lines
      const mergedItems = mergeTextItems(mappedRawItems, viewport, pageNumber);
      
      // 4. Assign editability classification
      const classifiedItems = mergedItems.map(item => {
        const hasRefs = item.contentStreamRefs && item.contentStreamRefs.length > 0;
        return {
          ...item,
          classification: hasRefs ? "Directly Editable" : "Reconstructed (Editable)",
          editable: true
        };
      });

      const isScanned = textContent.items.length < 5;

      setPages(prev => {
        const pageIndex = pageNumber - 1;
        if (!prev[pageIndex] || prev[pageIndex].isLoaded) return prev;
        
        const updatedPage = {
          ...prev[pageIndex],
          width: viewport.width,   // Rotated width
          height: viewport.height, // Rotated height
          rotation: page.rotate || 0,
          isScanned: isScanned,
          textItems: classifiedItems,
          isLoaded: true
        };
        
        const newPages = [...prev];
        newPages[pageIndex] = updatedPage;
        return newPages;
      });

      if (isScanned) {
        setIsScannedPDF(true);
      }
    } catch (err) {
      console.error(`Error loading page ${pageNumber} data:`, err);
    }
  };

  // Triggers when page renders in editor (lazy check) - optimized dependency checks
  const isCurrentPageLoaded = pages[activePageNum - 1]?.isLoaded;
  const isCurrentPageBlank = pages[activePageNum - 1]?.isBlank;

  useEffect(() => {
    if (pages.length > 0 && !isCurrentPageLoaded && !isCurrentPageBlank) {
      loadPageData(activePageNum);
    }
  }, [activePageNum, isCurrentPageLoaded, isCurrentPageBlank, pages.length]);

  // Smart character/word merging algorithm utilizing viewport projection for rotated coordinate alignment
  const mergeTextItems = (items, viewport, pageNumber) => {
    if (!items || items.length === 0) return [];
    
    // Group by vertical position (Y coordinate in viewport space) with 4pt tolerance
    const tolerance = 4;
    const rows = [];
    
    items.forEach(item => {
      const fontHeight = Math.hypot(item.transform[2], item.transform[3]);
      const fontSize = fontHeight > 0 ? fontHeight : 10;
      
      const x = item.transform[4];
      const y = item.transform[5];
      const w = item.width || (item.str.length * fontSize * 0.5);
      const h = fontSize;
      
      // Project both diagonal corners of the PDF text box to viewport space to handle arbitrary page rotations
      const [vx1, vy1] = viewport.convertToViewportPoint(x, y);
      const [vx2, vy2] = viewport.convertToViewportPoint(x + w, y + h);
      
      const left = Math.min(vx1, vx2);
      const top = Math.min(vy1, vy2);
      const width = Math.abs(vx1 - vx2);
      const height = Math.abs(vy1 - vy2);
      
      let foundRow = rows.find(r => Math.abs(r.y - top) < tolerance);
      
      const parsedItem = {
        text: item.str,
        x: left,
        y: top,
        width: width,
        height: height,
        fontSize: fontSize,
        fontFamily: item.fontName || 'Helvetica',
      };
      
      if (foundRow) {
        foundRow.items.push(parsedItem);
      } else {
        rows.push({
          y: top,
          items: [parsedItem]
        });
      }
    });
    
    // Sort rows vertically (top to bottom)
    rows.sort((a, b) => a.y - b.y);
    
    const mergedItems = [];
    let idCounter = 0;
    
    rows.forEach(row => {
      // Sort items in this row horizontally (left to right)
      row.items.sort((a, b) => a.x - b.x);
      if (row.items.length === 0) return;
      
      let current = { ...row.items[0] };
      
      for (let i = 1; i < row.items.length; i++) {
        const next = row.items[i];
        const spaceBetween = next.x - (current.x + current.width);
        
        // Deduplicate identical or overlapping bold/double-strike runs
        if (Math.abs(next.x - current.x) < 3 && (current.text.includes(next.text) || next.text.includes(current.text))) {
          if (next.text.length > current.text.length) {
            current.text = next.text;
            current.width = Math.max(current.width, next.width);
          }
          continue;
        }
        
        // Merge criteria: spacing is small enough to belong to the same text line
        if (spaceBetween < current.fontSize * 2.2) {
          const addSpace = spaceBetween > current.fontSize * 0.18;
          current.text = current.text + (addSpace ? ' ' : '') + next.text;
          current.width = (next.x + next.width) - current.x;
          current.height = Math.max(current.height, next.height);
          current.fontSize = Math.max(current.fontSize, next.fontSize);
        } else {
          if (current.text.trim().length > 0) {
            mergedItems.push({
              id: `text-${pageNumber}-${idCounter++}`,
              text: current.text,
              originalText: current.text,
              x: current.x,
              y: current.y,
              width: current.width,
              height: current.height,
              fontSize: current.fontSize,
              fontFamily: current.fontFamily,
              color: '#000000',
              backgroundColor: '#ffffff',
              isModified: false,
              isDeleted: false,
              isAdded: false
            });
          }
          current = { ...next };
        }
      }
      
      if (current.text.trim().length > 0) {
        mergedItems.push({
          id: `text-${pageNumber}-${idCounter++}`,
          text: current.text,
          originalText: current.text,
          x: current.x,
          y: current.y,
          width: current.width,
          height: current.height,
          fontSize: current.fontSize,
          fontFamily: current.fontFamily,
          color: '#000000',
          backgroundColor: '#ffffff',
          isModified: false,
          isDeleted: false,
          isAdded: false
        });
      }
    });
    
    return mergedItems;
  };

  // Render the current page onto the workspace canvas
  useEffect(() => {
    let isCancelled = false;

    const renderActivePage = async () => {
      const doc = pdfDocumentRef.current;
      if (!doc || pages.length === 0) return;
      
      const currentPage = pages[activePageNum - 1];
      if (!currentPage || !currentPage.isLoaded || currentPage.isBlank) {
        // Clear canvas if blank page
        if (canvasRef.current) {
          const ctx = canvasRef.current.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvasRef.current.width, canvasRef.current.height);
        }
        return;
      }
      
      try {
        const page = await doc.getPage(activePageNum);
        if (isCancelled) return; // Abort if component was unmounted or state changed
        
        // Cancel any pending render operations on this main canvas
        if (activeRenderTaskRef.current) {
          try {
            activeRenderTaskRef.current.cancel();
          } catch (e) {}
        }

        const canvas = canvasRef.current;
        if (!canvas) return;
        
        const context = canvas.getContext('2d');
        const pixelRatio = window.devicePixelRatio || 1.5;
        const viewport = page.getViewport({ scale: zoom * pixelRatio, rotation: currentPage.rotation });
        
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        
        // CSS dimensions scaled to current zoom
        canvas.style.width = `${viewport.width / pixelRatio}px`;
        canvas.style.height = `${viewport.height / pixelRatio}px`;
        
        const renderContext = {
          canvasContext: context,
          viewport: viewport,
        };
        
        if (isCancelled) return; // Abort right before rendering to avoid canvas collision
        
        const renderTask = page.render(renderContext);
        activeRenderTaskRef.current = renderTask;

        await renderTask.promise;
      } catch (err) {
        if (!isCancelled && err.name !== 'RenderingCancelledException') {
          console.error("Error rendering PDF page to canvas:", err);
        }
      }
    };

    renderActivePage();

    return () => {
      isCancelled = true;
      if (activeRenderTaskRef.current) {
        try {
          activeRenderTaskRef.current.cancel();
        } catch (e) {}
      }
    };
  }, [activePageNum, zoom, pages]);

  // OCR Processing Function - running completely in the client using Web Workers
  const runOCR = async (targetPageNum = null) => {
    const doc = pdfDocumentRef.current;
    if (!doc) return;
    
    const pagesToOcr = targetPageNum 
      ? [targetPageNum] 
      : pages.filter(p => p.isScanned && !p.ocrProcessed).map(p => p.pageNumber);
      
    if (pagesToOcr.length === 0) {
      showToast("No scanned pages found that require OCR.", "info");
      return;
    }
    
    setIsProcessingOcrGlobal(true);
    setOcrGlobalProgress(0);
    
    try {
      setOcrStatusText("Initializing Tesseract OCR Engine...");
      const worker = await createWorker('eng');
      
      let completedCount = 0;
      for (const pNum of pagesToOcr) {
        setOcrStatusText(`Processing Page ${pNum} of ${pdfDoc.numPages}...`);
        
        // Update page state to loading
        setPages(prev => prev.map(p => p.pageNumber === pNum ? { ...p, isProcessingOcr: true, ocrProgress: 0 } : p));
        
        // Render page at high scale (2.5x) for accurate OCR
        const page = await doc.getPage(pNum);
        const tempCanvas = document.createElement('canvas');
        const ctx = tempCanvas.getContext('2d');
        const viewport = page.getViewport({ scale: 2.5, rotation: pages[pNum-1].rotation });
        
        tempCanvas.width = viewport.width;
        tempCanvas.height = viewport.height;
        
        await page.render({
          canvasContext: ctx,
          viewport: viewport
        }).promise;
        
        // OCR process using canvas element directly
        const result = await worker.recognize(tempCanvas, {}, {
          logger: m => {
            if (m.status === 'recognizing') {
              const prog = Math.round(m.progress * 100);
              // Update page-specific OCR progress
              setPages(prev => prev.map(p => p.pageNumber === pNum ? { ...p, ocrProgress: prog } : p));
              // Update global status progress
              const totalProgress = Math.round(((completedCount + m.progress) / pagesToOcr.length) * 100);
              setOcrGlobalProgress(totalProgress);
            }
          }
        });
        
        const { lines } = result.data;
        
        // Map OCR pixel coordinates from the high resolution canvas back to PDF point dimensions
        const pdfWidth = pages[pNum - 1].width;
        const pdfHeight = pages[pNum - 1].height;
        const scaleX = pdfWidth / tempCanvas.width;
        const scaleY = pdfHeight / tempCanvas.height;
        
        const ocrTextItems = lines.map((line, idx) => {
          const bbox = line.bbox;
          const left = bbox.x0 * scaleX;
          const top = bbox.y0 * scaleY;
          const width = (bbox.x1 - bbox.x0) * scaleX;
          const height = (bbox.y1 - bbox.y0) * scaleY;
          const fontSize = Math.round(height * 0.8); // Font size is approx 80% line height
          
          return {
            id: `ocr-${pNum}-${idx}`,
            text: line.text.trim(),
            originalText: line.text.trim(),
            x: left,
            y: top,
            width: width,
            height: height,
            fontSize: fontSize,
            fontFamily: 'Helvetica',
            color: '#000000',
            confidence: line.confidence, // Save confidence level (0-100)
            isModified: false,
            isDeleted: false,
            isAdded: false,
          };
        }).filter(item => item.text.length > 0);
        
        // Update page with OCR text blocks
        setPages(prev => prev.map(p => p.pageNumber === pNum ? { 
          ...p, 
          isProcessingOcr: false, 
          ocrProcessed: true, 
          textItems: ocrTextItems 
        } : p));
        
        completedCount++;
        setOcrGlobalProgress(Math.round((completedCount / pagesToOcr.length) * 100));
      }
      
      await worker.terminate();
      setIsProcessingOcrGlobal(false);
      setOcrReviewMode(true); // Automatically toggle review layer
      showToast("OCR processing completed successfully! Review overlays enabled.", "success");
    } catch (err) {
      console.error("OCR execution error:", err);
      showToast("OCR processing failed. Check console.", "error");
      setIsProcessingOcrGlobal(false);
    }
  };

  // Render Page Thumbnail on demand and cache as an Image Data URL safely
  const ThumbnailRenderer = ({ pageObj }) => {
    const [thumbUrl, setThumbUrl] = useState(pageObj.thumbnailUrl);
    const canvasRefLocal = useRef(null);

    useEffect(() => {
      let active = true;
      let renderTask = null;
      if (thumbUrl) return; // Already rendered

      const generateThumbnail = async () => {
        if (pageObj.isBlank) {
          setThumbUrl("blank");
          return;
        }

        const doc = pdfDocumentRef.current;
        if (!doc) return;

        try {
          const page = await doc.getPage(pageObj.pageNumber);
          if (!active) return; // Abort if thumbnail unmounted during document page retrieval
          
          // Render at 0.18 scale for a nice responsive thumbnail image
          const viewport = page.getViewport({ scale: 0.18, rotation: pageObj.rotation });
          
          const canvas = canvasRefLocal.current;
          if (!canvas) return;

          canvas.width = viewport.width;
          canvas.height = viewport.height;
          
          const ctx = canvas.getContext('2d');
          
          if (!active) return; // Abort immediately before starting PDF.js render operation
          
          renderTask = page.render({
            canvasContext: ctx,
            viewport: viewport
          });
          
          await renderTask.promise;
          
          if (active) {
            const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
            setThumbUrl(dataUrl);
            // Cache back into parent state to preserve on scroll/reorder
            setPages(prev => prev.map(p => p.pageNumber === pageObj.pageNumber ? { ...p, thumbnailUrl: dataUrl } : p));
          }
        } catch (err) {
          if (active && err.name !== 'RenderingCancelledException') {
            console.warn("Error rendering thumbnail", err);
          }
        }
      };

      generateThumbnail();
      
      return () => {
        active = false;
        if (renderTask) {
          try {
            renderTask.cancel();
          } catch (e) {}
        }
      };
    }, [pageObj.pageNumber, pageObj.rotation, pageObj.isBlank]);

    if (thumbUrl === "blank") {
      return (
        <div className="w-full h-full bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 flex items-center justify-center rounded shadow-sm">
          <FileText className="h-6 w-6 text-zinc-400" />
        </div>
      );
    }

    return (
      <div className="relative w-full h-full flex items-center justify-center bg-zinc-100 dark:bg-zinc-900 rounded overflow-hidden border border-zinc-200 dark:border-zinc-800">
        {!thumbUrl && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
          </div>
        )}
        <canvas ref={canvasRefLocal} className="hidden" />
        {thumbUrl && (
          <img src={thumbUrl} alt={`Page ${pageObj.pageNumber}`} className="max-w-full max-h-full object-contain" />
        )}
      </div>
    );
  };

  // Add a brand new text overlay at a specific coordinate click point
  const handleWorkspaceClick = (e) => {
    if (tool !== "add-text") return;
    
    // Get mouse coordinate click relative to workspace container
    const container = workspaceContainerRef.current;
    if (!container) return;
    
    const rect = container.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;
    
    // Convert click coordinates relative to PDF points based on current Zoom level
    const xPoints = clickX / zoom;
    const yPoints = clickY / zoom;

    const newId = `added-${Date.now()}`;
    const newItem = {
      id: newId,
      text: "Double-click to edit text",
      originalText: "",
      x: xPoints,
      y: yPoints,
      width: 180,
      height: 20,
      fontSize: 14,
      fontFamily: "Helvetica",
      color: "#000000",
      backgroundColor: "#ffffff",
      isModified: false,
      isDeleted: false,
      isAdded: true,
    };

    setPages(prev => prev.map((p, idx) => {
      if (idx === activePageNum - 1) {
        return {
          ...p,
          textItems: [...p.textItems, newItem]
        };
      }
      return p;
    }));

    setSelectedItemId(newId);
    setEditingItemId(newId);
    setTool("select"); // Return to standard pointer tool automatically
    showToast("Added new text block. Drag to move, type to modify.", "success");
  };

  // Drag operations (absolute movement inside the coordinate plane)
  const dragStartRef = useRef(null);
  
  const startDrag = (e, item) => {
    if (tool !== "select" || editingItemId === item.id) return;
    e.preventDefault();
    e.stopPropagation();
    
    setSelectedItemId(item.id);
    dragStartRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      originalX: item.x,
      originalY: item.y
    };

    window.addEventListener('mousemove', handleDragMove);
    window.addEventListener('mouseup', handleDragEnd);
  };

  const handleDragMove = (e) => {
    if (!dragStartRef.current) return;
    
    const deltaX = e.clientX - dragStartRef.current.startX;
    const deltaY = e.clientY - dragStartRef.current.startY;
    
    // Scale motion relative to zoom factor!
    const deltaXPoints = deltaX / zoom;
    const deltaYPoints = deltaY / zoom;
    
    setPages(prev => prev.map((p, pIdx) => {
      if (pIdx === activePageNum - 1) {
        return {
          ...p,
          textItems: p.textItems.map(item => {
            if (item.id === selectedItemId) {
              return {
                ...item,
                x: Math.max(0, Math.min(p.width - item.width, dragStartRef.current.originalX + deltaXPoints)),
                y: Math.max(0, Math.min(p.height - item.height, dragStartRef.current.originalY + deltaYPoints)),
                isModified: true
              };
            }
            return item;
          })
        };
      }
      return p;
    }));
  };

  const handleDragEnd = () => {
    dragStartRef.current = null;
    window.removeEventListener('mousemove', handleDragMove);
    window.removeEventListener('mouseup', handleDragEnd);
  };

  // Resize operations (resize handles)
  const resizeStartRef = useRef(null);

  const startResize = (e, item, handleType) => {
    e.preventDefault();
    e.stopPropagation();
    
    resizeStartRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      originalWidth: item.width,
      originalHeight: item.height,
      originalX: item.x,
      originalY: item.y,
      originalFontSize: item.fontSize,
      handleType
    };

    window.addEventListener('mousemove', handleResizeMove);
    window.addEventListener('mouseup', handleResizeEnd);
  };

  const handleResizeMove = (e) => {
    if (!resizeStartRef.current) return;
    
    const deltaX = e.clientX - resizeStartRef.current.startX;
    const deltaY = e.clientY - resizeStartRef.current.startY;
    
    // Scale coordinates based on zoom factor
    const deltaXPoints = deltaX / zoom;
    const deltaYPoints = deltaY / zoom;
    
    setPages(prev => prev.map((p, pIdx) => {
      if (pIdx === activePageNum - 1) {
        return {
          ...p,
          textItems: p.textItems.map(item => {
            if (item.id === selectedItemId) {
              let newWidth = item.width;
              let newHeight = item.height;
              let newX = item.x;
              let newY = item.y;
              let newFontSize = item.fontSize;
              
              const info = resizeStartRef.current;
              
              if (info.handleType === 'se') {
                newWidth = Math.max(20, info.originalWidth + deltaXPoints);
                newHeight = Math.max(10, info.originalHeight + deltaYPoints);
              } else if (info.handleType === 'sw') {
                newWidth = Math.max(20, info.originalWidth - deltaXPoints);
                newHeight = Math.max(10, info.originalHeight + deltaYPoints);
                newX = Math.max(0, info.originalX + (info.originalWidth - newWidth));
              } else if (info.handleType === 'ne') {
                newWidth = Math.max(20, info.originalWidth + deltaXPoints);
                newHeight = Math.max(10, info.originalHeight - deltaYPoints);
                newY = Math.max(0, info.originalY + (info.originalHeight - newHeight));
              } else if (info.handleType === 'nw') {
                newWidth = Math.max(20, info.originalWidth - deltaXPoints);
                newHeight = Math.max(10, info.originalHeight - deltaYPoints);
                newX = Math.max(0, info.originalX + (info.originalWidth - newWidth));
                newY = Math.max(0, info.originalY + (info.originalHeight - newHeight));
              }
              
              // Scale font size proportionally if height changes significantly
              if (info.originalHeight > 0) {
                const ratio = newHeight / info.originalHeight;
                newFontSize = Math.max(6, Math.min(100, Math.round(info.originalFontSize * ratio)));
              }
              
              return {
                ...item,
                x: newX,
                y: newY,
                width: newWidth,
                height: newHeight,
                fontSize: newFontSize,
                isModified: true
              };
            }
            return item;
          })
        };
      }
      return p;
    }));
  };

  const handleResizeEnd = () => {
    resizeStartRef.current = null;
    window.removeEventListener('mousemove', handleResizeMove);
    window.removeEventListener('mouseup', handleResizeEnd);
  };

  // Change attributes of currently selected text block
  const updateSelectedField = (field, value) => {
    if (!selectedItemId) return;
    
    setPages(prev => prev.map((p, pIdx) => {
      if (pIdx === activePageNum - 1) {
        return {
          ...p,
          textItems: p.textItems.map(item => {
            if (item.id === selectedItemId) {
              const updated = {
                ...item,
                [field]: value,
                isModified: true
              };
              
              // Auto recalculate layout bounds for typography size alterations
              if (field === 'fontSize') {
                updated.height = Math.round(value * 1.25);
              }
              
              return updated;
            }
            return item;
          })
        };
      }
      return p;
    }));
  };

  // Delete an item from the text overlay layer
  const deleteSelectedTextItem = () => {
    if (!selectedItemId) return;
    
    
    setPages(prev => prev.map((p, pIdx) => {
      if (pIdx === activePageNum - 1) {
        return {
          ...p,
          textItems: p.textItems.map(item => {
            if (item.id === selectedItemId) {
              return { ...item, isDeleted: true };
            }
            return item;
          })
        };
      }
      return p;
    }));
    
    setSelectedItemId(null);
    setEditingItemId(null);
    showToast("Text item deleted.", "info");
  };

  // Duplicate the currently selected item
  const duplicateSelectedTextItem = () => {
    if (!selectedItemId) return;
    
    const currentPage = pages[activePageNum - 1];
    const itemToDuplicate = currentPage.textItems.find(i => i.id === selectedItemId);
    if (!itemToDuplicate) return;

    const duplicatedItem = {
      ...itemToDuplicate,
      id: `added-${Date.now()}`,
      x: Math.min(currentPage.width - itemToDuplicate.width, itemToDuplicate.x + 15),
      y: Math.min(currentPage.height - itemToDuplicate.height, itemToDuplicate.y + 15),
      isModified: true,
      isAdded: true,
      confidence: undefined,
    };

    setPages(prev => prev.map((p, pIdx) => {
      if (pIdx === activePageNum - 1) {
        return {
          ...p,
          textItems: [...p.textItems, duplicatedItem]
        };
      }
      return p;
    }));

    setSelectedItemId(duplicatedItem.id);
    showToast("Duplicated text item.", "success");
  };

  // Text search capability within rendering pages
  useEffect(() => {
    if (!searchTerm.trim()) {
      setSearchMatches([]);
      setCurrentSearchIdx(-1);
      return;
    }

    const matches = [];
    pages.forEach((page, pIdx) => {
      page.textItems.forEach(item => {
        if (!item.isDeleted && item.text.toLowerCase().includes(searchTerm.toLowerCase())) {
          matches.push({
            pageNumber: page.pageNumber,
            itemId: item.id,
            text: item.text
          });
        }
      });
    });

    setSearchMatches(matches);
    if (matches.length > 0) {
      setCurrentSearchIdx(0);
      // Automatically jump to the page of the first match
      setActivePageNum(matches[0].pageNumber);
      setSelectedItemId(matches[0].itemId);
    } else {
      setCurrentSearchIdx(-1);
    }
  }, [searchTerm, pages]);

  const navigateSearch = (direction) => {
    if (searchMatches.length === 0) return;
    
    let nextIdx = currentSearchIdx;
    if (direction === 'next') {
      nextIdx = (currentSearchIdx + 1) % searchMatches.length;
    } else {
      nextIdx = (currentSearchIdx - 1 + searchMatches.length) % searchMatches.length;
    }

    setCurrentSearchIdx(nextIdx);
    const match = searchMatches[nextIdx];
    setActivePageNum(match.pageNumber);
    setSelectedItemId(match.itemId);
  };

  // Sidebar Page Reordering, Rotation, and Deletion
  const movePage = (index, direction) => {
    if (direction === 'up' && index === 0) return;
    if (direction === 'down' && index === pages.length - 1) return;

    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    const newPages = [...pages];
    
    // Swap the elements in array
    const temp = newPages[index];
    newPages[index] = newPages[targetIndex];
    newPages[targetIndex] = temp;
    
    // Correct active page reference
    if (activePageNum === index + 1) {
      setActivePageNum(targetIndex + 1);
    } else if (activePageNum === targetIndex + 1) {
      setActivePageNum(index + 1);
    }

    // Refresh page numbers based on order
    const reorderedPages = newPages.map((page, idx) => ({
      ...page,
      pageNumber: idx + 1
    }));
    
    setPages(reorderedPages);
    showToast(`Page moved ${direction === 'up' ? 'earlier' : 'later'} in document hierarchy.`, "info");
  };

  const rotatePage = (index) => {
    setPages(prev => prev.map((p, idx) => {
      if (idx === index) {
        const nextRot = (p.rotation + 90) % 360;
        // Invalidate thumbnail cache so it regenerates at the rotated angle
        return {
          ...p,
          rotation: nextRot,
          thumbnailUrl: null
        };
      }
      return p;
    }));
    showToast("Page rotated 90 degrees.", "success");
  };

  const deletePage = (index) => {
    if (pages.length <= 1) {
      showToast("A PDF document must contain at least 1 page.", "warning");
      return;
    }

    const newPages = pages.filter((_, idx) => idx !== index).map((p, idx) => ({
      ...p,
      pageNumber: idx + 1
    }));

    setPages(newPages);
    if (activePageNum > newPages.length) {
      setActivePageNum(newPages.length);
    }
    showToast("Page deleted from document structure.", "error");
  };

  const addBlankPage = (index) => {
    // Determine dimensions (match current active page or fall back to standard Letter)
    const prevPage = pages[index];
    const width = prevPage ? prevPage.width : 612;
    const height = prevPage ? prevPage.height : 792;

    const newPageObj = {
      pageNumber: index + 2,
      originalPageIndex: -1, // Denotes no mapping to original document bytes
      width,
      height,
      rotation: 0,
      isScanned: false,
      ocrProcessed: false,
      isProcessingOcr: false,
      ocrProgress: 0,
      textItems: [],
      isLoaded: true,
      thumbnailUrl: "blank",
      isBlank: true
    };

    const newPages = [...pages];
    newPages.splice(index + 1, 0, newPageObj);
    
    // Re-index all page numbers
    const updatedPages = newPages.map((p, idx) => ({
      ...p,
      pageNumber: idx + 1
    }));

    setPages(updatedPages);
    setActivePageNum(index + 2);
    showToast("Blank page inserted successfully.", "success");
  };

  // Core Exporter: Merges pages, masks old texts, overlays new texts entirely in browser using PDF projection
  const exportPDF = async () => {
    if (pages.length === 0) return;
    
    showToast("Starting PDF generation...", "info");
    
    try {
      const newPdfDoc = await PDFDocument.create();
      
      let originalPdfDoc = null;
      if (originalPdfBytesRef.current) {
        originalPdfDoc = await PDFDocument.load(originalPdfBytesRef.current.slice(0));
      }

      // Embed core standard fonts for writing
      const helveticaFont = await newPdfDoc.embedFont(StandardFonts.Helvetica);
      const timesFont = await newPdfDoc.embedFont(StandardFonts.TimesRoman);
      const courierFont = await newPdfDoc.embedFont(StandardFonts.Courier);

      const fontSelector = (fontName) => {
        const lower = fontName.toLowerCase();
        if (lower.includes("serif") || lower.includes("times")) return timesFont;
        if (lower.includes("mono") || lower.includes("courier")) return courierFont;
        return helveticaFont;
      };

      // Helper to convert HEX colors to RGB
      const hexToRgb = (hex) => {
        const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
        return result ? rgb(
          parseInt(result[1], 16) / 255,
          parseInt(result[2], 16) / 255,
          parseInt(result[3], 16) / 255
        ) : rgb(0, 0, 0);
      };

      for (const pageState of pages) {
        let pdfPage = null;
        let pdfjsPage = null;

        if (pageState.isBlank || pageState.originalPageIndex === -1) {
          // If blank added page, construct new empty page size
          pdfPage = newPdfDoc.addPage([pageState.width, pageState.height]);
        } else if (originalPdfDoc) {
          // Copy page from original bytes using original index
          const [copiedPage] = await newPdfDoc.copyPages(originalPdfDoc, [pageState.originalPageIndex]);
          pdfPage = newPdfDoc.addPage(copiedPage);
          
          try {
            pdfjsPage = await pdfDocumentRef.current.getPage(pageState.pageNumber);
          } catch (e) {
            console.warn("Could not load PDF.js page for export coordinate conversion", e);
          }
        }

        if (!pdfPage) continue;

        // Apply rotation degrees
        pdfPage.setRotation(degrees(pageState.rotation));
        const { width: pWidth, height: pHeight } = pdfPage.getSize();

        // Build a PDF.js viewport at scale 1.0 with rotation to convert coordinates back
        let viewport = null;
        if (pdfjsPage) {
          viewport = pdfjsPage.getViewport({ scale: 1.0, rotation: pageState.rotation });
        }

        // Helper to convert viewport points back to native PDF points
        const convertCoords = (x, y) => {
          if (viewport) {
            const [pdfX, pdfY] = viewport.convertToPdfPoint(x, y);
            return { x: pdfX, y: pdfY };
          } else {
            return { x, y: pHeight - y };
          }
        };

        // Check if this page has any modified or deleted original Directly Editable text items
        const hasDirtyDirectlyEditable = pageState.textItems.some(item => !item.isAdded && (item.isModified || item.isDeleted) && item.classification === "Directly Editable");

        if (hasDirtyDirectlyEditable) {
          // Embed EditProHelvetica font in page resources so replaced text can use it
          try {
            pdfPage.node.newFontDictionary('EditProHelvetica', helveticaFont.ref);
          } catch (err) {
            console.warn("Could not embed custom font in page resources", err);
          }

          // Strip original text content streams from the page node
          const pageLeaf = pdfPage.node;
          const contentsRef = pageLeaf.get(PDFName.of('Contents'));
          if (contentsRef) {
            const context = pageLeaf.context;
            const contents = context.lookup(contentsRef);

            // Group all contentStreamRefs of modified/deleted items on this page by streamIndex
            const streamRefsMap = {};
            pageState.textItems.forEach(item => {
              if (!item.isAdded && (item.isModified || item.isDeleted) && item.contentStreamRefs) {
                item.contentStreamRefs.forEach(ref => {
                  const sIdx = ref.streamIndex;
                  if (!streamRefsMap[sIdx]) streamRefsMap[sIdx] = [];
                  streamRefsMap[sIdx].push({
                    item,
                    op: ref.op,
                    opIndex: ref.opIndex
                  });
                });
              }
            });

            const processStream = (stream, streamIndex) => {
              const streamRefs = streamRefsMap[streamIndex] || [];
              if (streamRefs.length === 0) return stream; // No changes in this stream

              let bytes;
              if (stream instanceof PDFRawStream) {
                bytes = decodePDFRawStream(stream).decode();
              } else if (typeof stream.getUnencodedContents === "function") {
                bytes = stream.getUnencodedContents();
              } else if (typeof stream.getContents === "function") {
                bytes = stream.getContents();
              } else {
                return null;
              }

              // Tokenize
              const tokens = tokenizeContentStream(bytes);

              // Sort refs in descending order of opIndex to prevent index shift issues
              const sortedRefs = [...streamRefs].sort((a, b) => b.opIndex - a.opIndex);

              for (const ref of sortedRefs) {
                const item = ref.item;
                const op = ref.op;
                
                let startIdx = 0;
                let endIdx = 0; // inclusive
                
                if (op.type === 'Tj') {
                  startIdx = op.operatorIndex - 1;
                  endIdx = op.operatorIndex;
                } else if (op.type === 'TJ') {
                  startIdx = op.arrayStartTokenIndex;
                  endIdx = op.operatorIndex;
                } else {
                  continue;
                }
                
                if (startIdx < 0 || endIdx >= tokens.length) continue;

                if (item.isDeleted) {
                  // Remove the operator and its arguments completely
                  tokens.splice(startIdx, endIdx - startIdx + 1);
                } else if (item.isModified) {
                  // Replace with font setting (/EditProHelvetica [fontSize] Tf) and Tj operator
                  const replacementTokens = [
                    { type: 'name', value: 'EditProHelvetica' },
                    { type: 'number', value: item.fontSize },
                    { type: 'operator', value: 'Tf' },
                    { type: 'string', value: item.text },
                    { type: 'operator', value: 'Tj' }
                  ];
                  tokens.splice(startIdx, endIdx - startIdx + 1, ...replacementTokens);
                }
              }

              // Serialize back to bytes
              const newBytes = serializeTokens(tokens);

              // Clone dict and remove Filter/Length to write raw uncompressed stream
              const newDict = stream.dict.clone();
              newDict.delete(PDFName.of("Filter"));
              newDict.delete(PDFName.of("Length"));

              return PDFRawStream.of(newDict, newBytes);
            };

            if (contents instanceof PDFArray) {
              for (let i = 0; i < contents.size(); i++) {
                const ref = contents.get(i);
                const stream = context.lookup(ref);
                if (stream instanceof PDFStream) {
                  const newStream = processStream(stream, i);
                  if (newStream && newStream !== stream) {
                    const newRef = context.register(newStream);
                    contents.set(i, newRef);
                  }
                }
              }
            } else if (contents instanceof PDFStream) {
              const newStream = processStream(contents, -1);
              if (newStream && newStream !== contents) {
                const newRef = context.register(newStream);
                pageLeaf.set(PDFName.of('Contents'), newRef);
              }
            }
          }
        }

        // 1. Masking Pass: Draw solid white rectangles over original positions of modified/deleted OCR or Reconstructed items
        for (const item of pageState.textItems) {
          const isOcrModifiedOrDeleted = item.classification === "OCR Editable" && (item.isModified || item.isDeleted);
          const isReconstructedModifiedOrDeleted = item.classification === "Reconstructed (Editable)" && (item.isModified || item.isDeleted);

          if (!item.isAdded && (isOcrModifiedOrDeleted || isReconstructedModifiedOrDeleted)) {
            try {
              const p1 = convertCoords(item.x, item.y);
              const p2 = convertCoords(item.x + item.width, item.y + item.height);
              
              const rectX = Math.min(p1.x, p2.x);
              const rectY = Math.min(p1.y, p2.y);
              const rectW = Math.abs(p2.x - p1.x);
              const rectH = Math.abs(p2.y - p1.y);

              pdfPage.drawRectangle({
                x: rectX,
                y: rectY,
                width: rectW,
                height: rectH,
                color: rgb(1, 1, 1), // Solid white mask
              });
            } catch (err) {
              console.warn("Could not draw mask rectangle for item:", item, err);
            }
          }
        }

        // 2. Text Drawing Pass: Draw replacement text overlays
        for (const item of pageState.textItems) {
          const shouldDrawVisible = item.isAdded || 
                                    ((item.classification === "OCR Editable" || item.classification === "Reconstructed (Editable)") && item.isModified && !item.isDeleted);
                                    
          const shouldDrawInvisible = item.classification === "OCR Editable" && !item.isModified && !item.isDeleted;

          if (shouldDrawVisible || shouldDrawInvisible) {
            const lines = item.text.split('\n');
            const font = fontSelector(item.fontFamily);
            const lineSpacing = item.fontSize * 1.25;

            lines.forEach((lineText, lineIdx) => {
              // Convert the top-left of this line to PDF coordinates
              const lineTop = item.y + (lineIdx * lineSpacing);
              const lineBottom = lineTop + item.fontSize;
              const coords = convertCoords(item.x, lineBottom);

              pdfPage.drawText(lineText, {
                x: coords.x,
                y: coords.y + (item.fontSize * 0.15), // add slight adjustment for baseline
                size: item.fontSize,
                font: font,
                color: hexToRgb(item.color || "#000000"),
                opacity: shouldDrawInvisible ? 0.0 : 1.0,
              });
            });
          }
        }
      }

      // Output bytes
      const pdfBytes = await newPdfDoc.save();
      
      // Force trigger client side download
      const blob = new Blob([pdfBytes], { type: "application/pdf" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = pdfName.replace(".pdf", "_edited.pdf") || "document_edited.pdf";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      
      showToast("PDF saved and downloaded successfully!", "success");
    } catch (err) {
      console.error("Error creating and saving final PDF:", err);
      showToast("PDF Generation failed.", "error");
    }
  };

  // Helper variable for active page object
  const activePage = pages[activePageNum - 1];

  // Selected item reference in details inspector panel
  const selectedItem = activePage?.textItems.find(i => i.id === selectedItemId && !i.isDeleted);

  // Quick navigation hotkeys
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;

      if (e.key === "ArrowLeft") {
        setActivePageNum(prev => Math.max(1, prev - 1));
      } else if (e.key === "ArrowRight") {
        setActivePageNum(prev => Math.min(pages.length, prev + 1));
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedItemId) deleteSelectedTextItem();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedItemId, pages.length]);

  return (
    <div className="flex flex-col h-screen overflow-hidden transition-colors duration-300">
      
      {/* Toast Notification */}
      <AnimatePresence>
        {toast && (
          <motion.div 
            initial={{ opacity: 0, y: -50, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -20, scale: 0.95 }}
            className={`fixed top-4 left-1/2 transform -translate-x-1/2 z-[100] px-6 py-3 rounded-full flex items-center gap-3 shadow-xl ${
              toast.type === "success" ? "bg-green-600 text-white" :
              toast.type === "error" ? "bg-red-600 text-white" :
              toast.type === "warning" ? "bg-amber-600 text-white" :
              "bg-zinc-800 text-zinc-100"
            }`}
          >
            <Info className="h-5 w-5 shrink-0" />
            <span className="text-sm font-medium">{toast.message}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* OCR processing global modal */}
      <AnimatePresence>
        {isProcessingOcrGlobal && (
          <div className="fixed inset-0 bg-black/70 backdrop-blur-md flex items-center justify-center z-50 p-6">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-zinc-900 border border-zinc-800 p-8 rounded-2xl max-w-md w-full shadow-2xl text-center space-y-6 text-zinc-100"
            >
              <div className="relative mx-auto w-20 h-20 flex items-center justify-center bg-primary/10 rounded-full">
                <Sparkles className="h-10 w-10 text-primary animate-pulse" />
              </div>
              <div className="space-y-2">
                <h3 className="text-xl font-bold font-outfit">Running Browser-OCR</h3>
                <p className="text-zinc-400 text-sm">{ocrStatusText}</p>
              </div>

              {/* Progress Slider */}
              <div className="space-y-2">
                <div className="w-full bg-zinc-800 rounded-full h-3 overflow-hidden">
                  <div 
                    className="bg-primary h-full rounded-full transition-all duration-300 ease-out"
                    style={{ width: `${ocrGlobalProgress}%` }}
                  />
                </div>
                <div className="flex justify-between text-xs text-zinc-500 font-mono">
                  <span>Client-Side Tesseract</span>
                  <span>{ocrGlobalProgress}%</span>
                </div>
              </div>
              
              <div className="text-[11px] text-zinc-500 border-t border-zinc-800/80 pt-4 flex items-center gap-1.5 justify-center">
                <AlertCircle className="h-3 w-3" />
                No data is sent to a server. Processing runs in a Web Worker.
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Main Top Header Navbar */}
      <header className="h-16 px-6 border-b border-zinc-200 dark:border-zinc-800 bg-white/70 dark:bg-zinc-950/70 backdrop-blur-md flex items-center justify-between z-40 shrink-0">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-primary/10 rounded-xl">
            <FileText className="h-6 w-6 text-primary" />
          </div>
          <div>
            <h1 className="text-base font-bold tracking-tight font-outfit">PDF Edit Pro</h1>
            <p className="text-[10px] text-zinc-400 font-mono uppercase">100% Offline Editor</p>
          </div>
        </div>

        {/* Global actions/search */}
        {pdfFile && (
          <div className="flex items-center gap-2 max-w-sm w-full mx-4 relative">
            <Search className="absolute left-3 h-4 w-4 text-zinc-400 pointer-events-none" />
            <input 
              type="text"
              placeholder="Search text on page..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-20 py-1.5 text-xs bg-zinc-100 dark:bg-zinc-900 border-0 focus:ring-1 focus:ring-primary rounded-lg"
            />
            {searchMatches.length > 0 && (
              <div className="absolute right-2 flex items-center gap-1.5 bg-zinc-200 dark:bg-zinc-800 px-2 py-0.5 rounded text-[10px] font-mono">
                <span>{currentSearchIdx + 1}/{searchMatches.length}</span>
                <button onClick={() => navigateSearch('prev')} className="hover:text-primary"><ChevronLeft className="h-3 w-3" /></button>
                <button onClick={() => navigateSearch('next')} className="hover:text-primary"><ChevronRight className="h-3 w-3" /></button>
              </div>
            )}
          </div>
        )}

        <div className="flex items-center gap-3">
          {/* Dark / Light Toggle */}
          <button 
            onClick={() => setDarkMode(!darkMode)}
            className="p-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
            title="Toggle Theme"
          >
            {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          {pdfFile && (
            <button 
              onClick={exportPDF}
              className="flex items-center gap-2 px-4 py-2 bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-xs rounded-xl shadow-lg shadow-primary/20 transition-all duration-200"
            >
              <Download className="h-4 w-4" />
              Download PDF
            </button>
          )}
        </div>
      </header>

      {/* Main Workspace Frame */}
      <div className="flex-1 flex overflow-hidden">
        
        {/* If no PDF is uploaded yet, show drop area */}
        {!pdfFile ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 bg-zinc-50 dark:bg-zinc-900/40 relative">
            <div 
              onDragOver={(e) => { e.preventDefault(); setIsDraggingOver(true); }}
              onDragLeave={() => setIsDraggingOver(false)}
              onDrop={(e) => { e.preventDefault(); setIsDraggingOver(false); handleFileUpload(e.dataTransfer.files[0]); }}
              className={`max-w-xl w-full p-12 rounded-3xl border-2 border-dashed flex flex-col items-center text-center space-y-6 transition-all duration-300 ${
                isDraggingOver 
                  ? "border-primary bg-primary/5 scale-[1.02]" 
                  : "border-zinc-300 dark:border-zinc-800 bg-white dark:bg-zinc-950/60"
              }`}
            >
              <div className="p-5 bg-primary/10 rounded-2xl text-primary animate-bounce">
                <Upload className="h-10 w-10" />
              </div>
              <div className="space-y-2">
                <h2 className="text-2xl font-bold font-outfit text-zinc-900 dark:text-zinc-100">Upload PDF Document</h2>
                <p className="text-sm text-zinc-500">Drag & drop your PDF file here, or click to browse files</p>
              </div>
              <button 
                onClick={() => fileInputRef.current?.click()}
                className="px-6 py-3 bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 dark:text-zinc-900 text-white text-xs font-semibold rounded-xl transition shadow-lg"
              >
                Choose PDF File
              </button>
              <input 
                ref={fileInputRef}
                type="file"
                accept="application/pdf"
                className="hidden"
                onChange={(e) => handleFileUpload(e.target.files[0])}
              />
              <div className="grid grid-cols-3 gap-4 w-full pt-8 border-t border-zinc-200 dark:border-zinc-800 text-left">
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">Security</div>
                  <div className="text-[11px] text-zinc-500">100% client-side. Files never leave your browser.</div>
                </div>
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">Features</div>
                  <div className="text-[11px] text-zinc-500">Modify digital text layers, layout, order & blank pages.</div>
                </div>
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">Client OCR</div>
                  <div className="text-[11px] text-zinc-500">Tesseract engine. Edit scanned pages instantly.</div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* Main Editor Workspace divided into Sidebar - Workspace Canvas - Inspector */
          <>
            {/* Left Page List Sidebar */}
            <aside className="w-64 border-r border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 flex flex-col shrink-0">
              <div className="p-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between shrink-0">
                <span className="text-xs font-bold font-outfit text-zinc-400 uppercase tracking-wider">Page Manager</span>
                <span className="bg-zinc-100 dark:bg-zinc-900 text-[10px] font-mono px-2 py-0.5 rounded text-zinc-400 font-semibold">{pages.length} Pages</span>
              </div>
              
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {pages.map((p, idx) => (
                  <div 
                    key={p.pageNumber}
                    onClick={() => {
                      setActivePageNum(p.pageNumber);
                      setSelectedItemId(null);
                    }}
                    className={`relative p-2.5 rounded-xl border transition-all duration-200 cursor-pointer ${
                      activePageNum === p.pageNumber 
                        ? "border-primary bg-primary/5 ring-1 ring-primary/40 shadow-sm" 
                        : "border-zinc-200 dark:border-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-900/50"
                    }`}
                  >
                    {/* Thumbnail wrapper */}
                    <div className="aspect-[3/4] w-full mb-2 bg-zinc-50 dark:bg-zinc-900 rounded overflow-hidden">
                      <ThumbnailRenderer pageObj={p} />
                    </div>

                    {/* Page Actions and Numbers */}
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-mono font-bold text-zinc-400 dark:text-zinc-600">PAGE {p.pageNumber}</span>
                      
                      <div className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                        <button 
                          onClick={() => movePage(idx, 'up')}
                          disabled={idx === 0}
                          title="Move Page Up"
                          className="p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 disabled:opacity-30 disabled:pointer-events-none hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          <MoveUp className="h-3.5 w-3.5" />
                        </button>
                        <button 
                          onClick={() => movePage(idx, 'down')}
                          disabled={idx === pages.length - 1}
                          title="Move Page Down"
                          className="p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 disabled:opacity-30 disabled:pointer-events-none hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          <MoveDown className="h-3.5 w-3.5" />
                        </button>
                        <button 
                          onClick={() => rotatePage(idx)}
                          title="Rotate Page"
                          className="p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          <RotateCw className="h-3.5 w-3.5" />
                        </button>
                        <button 
                          onClick={() => deletePage(idx)}
                          title="Delete Page"
                          className="p-1 rounded text-zinc-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Add blank page separator */}
                    <div className="absolute -bottom-2.5 left-1/2 transform -translate-x-1/2 z-10 opacity-0 hover:opacity-100 transition-opacity">
                      <button 
                        onClick={(e) => { e.stopPropagation(); addBlankPage(idx); }}
                        className="flex items-center gap-1 px-2 py-0.5 bg-primary hover:bg-primary/95 text-primary-foreground text-[9px] font-bold rounded-full shadow-lg"
                      >
                        <Plus className="h-2.5 w-2.5" /> Insert Blank
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="p-4 border-t border-zinc-200 dark:border-zinc-800 shrink-0">
                <button 
                  onClick={() => addBlankPage(pages.length - 1)}
                  className="w-full py-2 bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-900 dark:hover:bg-zinc-800 border border-dashed border-zinc-300 dark:border-zinc-700 hover:border-primary dark:hover:border-primary rounded-xl flex items-center justify-center gap-2 text-xs font-semibold text-zinc-500 hover:text-primary transition"
                >
                  <Plus className="h-4 w-4" /> Add Blank Page
                </button>
              </div>
            </aside>

            {/* Central Editor Viewport */}
            <main className="flex-1 flex flex-col bg-zinc-50 dark:bg-zinc-900/30 overflow-hidden relative">
              {/* Scan detection warn banner */}
              {isScannedPDF && activePage?.isScanned && !activePage?.ocrProcessed && (
                <div className="bg-amber-600/10 border-b border-amber-600/35 px-6 py-2.5 flex items-center justify-between text-amber-800 dark:text-amber-400 text-xs font-medium shrink-0">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="h-4 w-4" />
                    <span>This page appears to contain scanned image-only content. Run OCR to make its text layers editable.</span>
                  </div>
                  <button 
                    onClick={() => runOCR(activePageNum)}
                    className="flex items-center gap-1 px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-[10px] font-bold transition shadow-sm"
                  >
                    <Sparkles className="h-3.5 w-3.5" /> Run OCR (Current)
                  </button>
                </div>
              )}

              {/* Toolbar controls */}
              <div className="h-12 border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 flex items-center justify-between px-6 shrink-0 z-35">
                <div className="flex items-center gap-2">
                  <button 
                    onClick={() => { setTool("select"); setSelectedItemId(null); }}
                    className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 text-xs font-semibold transition ${
                      tool === "select" 
                        ? "bg-primary text-primary-foreground shadow" 
                        : "text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-900"
                    }`}
                  >
                    <Sliders className="h-4 w-4" /> Selection
                  </button>
                  <button 
                    onClick={() => setTool("add-text")}
                    className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 text-xs font-semibold transition ${
                      tool === "add-text" 
                        ? "bg-primary text-primary-foreground shadow" 
                        : "text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-900"
                    }`}
                  >
                    <Type className="h-4 w-4" /> Add Text
                  </button>
                </div>

                <div className="flex items-center gap-4">
                  {/* Zoom controls */}
                  <div className="flex items-center gap-1 bg-zinc-100 dark:bg-zinc-900 p-0.5 rounded-lg">
                    <button 
                      onClick={() => setZoom(prev => Math.max(0.5, prev - 0.1))}
                      className="p-1 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                    >
                      <ZoomOut className="h-3.5 w-3.5" />
                    </button>
                    <span className="text-[10px] font-mono font-bold text-zinc-500 px-1 w-12 text-center">{Math.round(zoom * 100)}%</span>
                    <button 
                      onClick={() => setZoom(prev => Math.min(3.0, prev + 0.1))}
                      className="p-1 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Quick page flip */}
                  <div className="flex items-center gap-2 text-xs">
                    <button 
                      onClick={() => { setActivePageNum(prev => Math.max(1, prev - 1)); setSelectedItemId(null); }}
                      disabled={activePageNum === 1}
                      className="p-1.5 rounded-lg border hover:bg-zinc-50 dark:hover:bg-zinc-900 disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span className="font-mono font-bold text-zinc-500">{activePageNum} / {pages.length}</span>
                    <button 
                      onClick={() => { setActivePageNum(prev => Math.min(pages.length, prev + 1)); setSelectedItemId(null); }}
                      disabled={activePageNum === pages.length}
                      className="p-1.5 rounded-lg border hover:bg-zinc-50 dark:hover:bg-zinc-900 disabled:opacity-40"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Workspace viewport area (Scrollable) */}
              <div 
                className="flex-1 overflow-auto p-8 flex items-start justify-center"
                style={{ cursor: tool === "add-text" ? "cell" : "default" }}
              >
                {/* PDF relative wrapper container */}
                {activePage && (
                  <div 
                    ref={workspaceContainerRef}
                    onClick={handleWorkspaceClick}
                    className="relative bg-white shadow-2xl border border-zinc-200 dark:border-zinc-800 transition-all duration-300"
                    style={{
                      width: activePage.width * zoom,
                      height: activePage.height * zoom,
                    }}
                  >
                    {/* Render canvas layer */}
                    <canvas ref={canvasRef} className="absolute inset-0 select-none pointer-events-none" />

                    {/* Interactive Text Overlay Item Layer */}
                    <div className="pdf-interaction-layer absolute inset-0">
                      {activePage.textItems.map((item) => {
                        const isSelected = selectedItemId === item.id;
                        const isEditing = editingItemId === item.id;
                        const isModified = item.isModified;
                        const isAdded = item.isAdded;

                        if (item.isDeleted) {
                          // Cover deleted original text on the canvas with a solid mask
                          if (isAdded) return null; // Added items that are deleted don't need a mask
                          return (
                            <div 
                              key={`mask-${item.id}`}
                              className="absolute pointer-events-none z-10"
                              style={{
                                left: item.x * zoom,
                                top: item.y * zoom,
                                width: item.width * zoom,
                                height: item.height * zoom,
                                backgroundColor: item.backgroundColor || "#ffffff",
                                boxShadow: `0 0 0 ${2.5 * zoom}px ${item.backgroundColor || "#ffffff"}`,
                              }}
                            />
                          );
                        }

                        // Determine colors dynamically to prevent overlapping duplicate text rendering
                        let textColor = item.color || "#000000";
                        let bgColor = "transparent";
                        
                        if (!isAdded && !isModified && !isSelected && !isEditing) {
                          // Unmodified and unselected text remains transparent so the user only sees 
                          // the high-fidelity native PDF canvas rendering.
                          textColor = "transparent";
                          bgColor = "transparent";
                        } else if (isSelected || isEditing) {
                          // Show customized mask background during editing/selection to cover original text
                          bgColor = item.backgroundColor || "#ffffff";
                        }
                        
                        // Confidence highlight classes if review mode is toggled
                        let ocrHighlight = "";
                        if (ocrReviewMode && item.confidence !== undefined) {
                          if (item.confidence >= 85) ocrHighlight = "ocr-high-confidence";
                          else if (item.confidence >= 60) ocrHighlight = "ocr-medium-confidence";
                          else ocrHighlight = "ocr-low-confidence";
                        }

                        return (
                          <React.Fragment key={item.id}>
                            {/* Render background mask under modified original items to hide canvas text */}
                            {(isModified && !isAdded) && (
                              <div 
                                className="absolute pointer-events-none z-10"
                                style={{
                                  left: item.x * zoom,
                                  top: item.y * zoom,
                                  width: item.width * zoom,
                                  height: item.height * zoom,
                                  backgroundColor: item.backgroundColor || "#ffffff",
                                  boxShadow: `0 0 0 ${2.5 * zoom}px ${item.backgroundColor || "#ffffff"}`,
                                }}
                              />
                            )}

                            <div 
                              onMouseDown={(e) => {
                                startDrag(e, item);
                              }}
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                setSelectedItemId(item.id);
                                setEditingItemId(item.id);
                              }}
                              className={`pdf-interactive-item group ${isSelected ? "selected" : ""} ${ocrHighlight}`}
                              style={{
                                left: item.x * zoom,
                                top: item.y * zoom,
                                width: item.width * zoom,
                                minHeight: item.height * zoom,
                                fontFamily: item.fontFamily.toLowerCase().includes("times") ? "Georgia, serif" :
                                           item.fontFamily.toLowerCase().includes("courier") ? "Courier New, monospace" :
                                           "Inter, sans-serif",
                                fontSize: item.fontSize * zoom,
                                color: textColor,
                                backgroundColor: bgColor,
                                lineHeight: 1.15,
                                zIndex: (isSelected || isEditing) ? 30 : 20,
                                boxShadow: (isSelected || isEditing) ? `0 0 0 ${2.5 * zoom}px ${item.backgroundColor || "#ffffff"}` : "none",
                                cursor: "move",
                              }}
                            >
                              {isEditing ? (
                                <textarea
                                  value={item.text}
                                  autoFocus
                                  onBlur={() => setEditingItemId(null)}
                                  onChange={(e) => {
                                    // Live sync character changes
                                    setPages(prev => prev.map((p, pIdx) => {
                                      if (pIdx === activePageNum - 1) {
                                        return {
                                          ...p,
                                          textItems: p.textItems.map(ti => {
                                            if (ti.id === item.id) {
                                              return {
                                                ...ti,
                                                text: e.target.value,
                                                isModified: true
                                              };
                                            }
                                            return ti;
                                          })
                                        };
                                      }
                                      return p;
                                    }));
                                  }}
                                  className="absolute inset-0 p-0 m-0 w-full h-full bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 border border-primary focus:ring-1 focus:ring-primary focus:outline-none resize-none font-inherit text-inherit leading-inherit align-top overflow-hidden"
                                  onClick={(e) => e.stopPropagation()}
                                  onMouseDown={(e) => e.stopPropagation()}
                                />
                              ) : (
                                <div className="w-full min-h-full whitespace-pre-wrap select-text leading-tight break-words">
                                  {item.text}
                                </div>
                              )}

                              {/* Resizing handles rendered on Selection */}
                              {isSelected && !isEditing && (
                                <>
                                  <div className="resize-handle resize-handle-se" onMouseDown={(e) => startResize(e, item, 'se')} />
                                  <div className="resize-handle resize-handle-sw" onMouseDown={(e) => startResize(e, item, 'sw')} />
                                  <div className="resize-handle resize-handle-ne" onMouseDown={(e) => startResize(e, item, 'ne')} />
                                  <div className="resize-handle resize-handle-nw" onMouseDown={(e) => startResize(e, item, 'nw')} />
                                </>
                              )}
                            </div>
                          </React.Fragment>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </main>

            {/* Right Property Inspector Panel */}
            <aside className="w-80 border-l border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 flex flex-col shrink-0 overflow-y-auto">
              
              {/* Segment 1: OCR Control Box */}
              <div className="p-5 border-b border-zinc-200 dark:border-zinc-800 space-y-4">
                <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100 font-bold font-outfit text-sm">
                  <Sparkles className="h-4.5 w-4.5 text-primary" />
                  <span>OCR Engine</span>
                </div>
                
                <p className="text-[11px] text-zinc-400">
                  Transcribe scanned documents into editable text overlays right inside the browser securely.
                </p>

                <div className="grid grid-cols-2 gap-2">
                  <button 
                    onClick={() => runOCR(activePageNum)}
                    className="w-full py-2 bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-900 dark:hover:bg-zinc-800 border text-[10px] font-bold rounded-lg transition"
                  >
                    OCR Active Page
                  </button>
                  <button 
                    onClick={() => runOCR(null)}
                    className="w-full py-2 bg-primary/15 hover:bg-primary/25 border border-primary/20 text-primary text-[10px] font-bold rounded-lg transition"
                  >
                    OCR All Pages
                  </button>
                </div>

                {activePage?.ocrProcessed && (
                  <div className="flex items-center justify-between border-t border-zinc-100 dark:border-zinc-900/60 pt-3">
                    <span className="text-[10px] text-zinc-400 font-medium">OCR Confidence Layer</span>
                    <button 
                      onClick={() => setOcrReviewMode(!ocrReviewMode)}
                      className={`px-2.5 py-1 rounded-md text-[9px] font-bold flex items-center gap-1 transition ${
                        ocrReviewMode 
                          ? "bg-green-600/10 text-green-600 border border-green-600/20" 
                          : "bg-zinc-100 dark:bg-zinc-900 text-zinc-500"
                      }`}
                    >
                      {ocrReviewMode ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                      {ocrReviewMode ? "Revealed" : "Hidden"}
                    </button>
                  </div>
                )}
              </div>

              {/* Segment 2: Inspector Layer Property Control */}
              <div className="flex-1 p-5 space-y-5">
                <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100 font-bold font-outfit text-sm">
                  <Sliders className="h-4.5 w-4.5 text-primary" />
                  <span>Field Inspector</span>
                </div>

                {selectedItem ? (
                  <div className="space-y-4">
                    {/* Editability Classification Badge */}
                    <div className="space-y-1 bg-zinc-50 dark:bg-zinc-900 p-3 rounded-lg border border-zinc-200 dark:border-zinc-800">
                      <label className="text-[10px] text-zinc-400 font-bold uppercase block">Editability Status</label>
                      <div className="flex items-center gap-1.5 mt-1">
                        {selectedItem.classification === "Directly Editable" && (
                          <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-green-500/15 text-green-500 border border-green-500/20">
                            Directly Editable
                          </span>
                        )}
                        {selectedItem.classification === "OCR Editable" && (
                          <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-blue-500/15 text-blue-500 border border-blue-500/20">
                            OCR Searchable Layer
                          </span>
                        )}
                        {selectedItem.classification === "Reconstructed (Editable)" && (
                          <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-amber-500/15 text-amber-500 border border-amber-500/20">
                            Reconstructed (Editable)
                          </span>
                        )}
                      </div>
                      {selectedItem.classification === "Reconstructed (Editable)" && (
                        <p className="text-[10px] text-amber-400 mt-1 leading-relaxed">
                          This text uses a subsetted font or complex layout encoding. PDF Edit Pro will reconstruct and visually edit this text seamlessly upon export.
                        </p>
                      )}
                    </div>

                    {/* Raw Text Box */}
                    <div className="space-y-1.5">
                      <label className="text-[10px] text-zinc-400 font-bold uppercase">Field Text</label>
                      <textarea 
                        value={selectedItem.text}
                        onChange={(e) => updateSelectedField("text", e.target.value)}
                        rows={3}
                        className="w-full p-2.5 text-xs bg-zinc-50 dark:bg-zinc-900 border rounded-lg focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50 disabled:cursor-not-allowed"
                      />
                    </div>

                    {/* Typography Config grid */}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <label className="text-[10px] text-zinc-400 font-bold uppercase">Font Size</label>
                        <div className="flex items-center border rounded-lg bg-zinc-50 dark:bg-zinc-900 overflow-hidden">
                          <input 
                            type="number" 
                            min="6" 
                            max="99" 
                            value={selectedItem.fontSize}
                            onChange={(e) => updateSelectedField("fontSize", parseInt(e.target.value) || 12)}
                            className="w-full border-0 bg-transparent text-xs p-2 focus:ring-0 focus:outline-none font-mono"
                          />
                          <span className="text-[10px] text-zinc-500 pr-2">pt</span>
                        </div>
                      </div>
                      
                      <div className="space-y-1.5">
                        <label className="text-[10px] text-zinc-400 font-bold uppercase">Color Hex</label>
                        <div className="flex items-center border rounded-lg bg-zinc-50 dark:bg-zinc-900 overflow-hidden relative px-2">
                          <input 
                            type="color" 
                            value={selectedItem.color}
                            onChange={(e) => updateSelectedField("color", e.target.value)}
                            className="w-6 h-6 border-0 bg-transparent cursor-pointer rounded overflow-hidden"
                          />
                          <input 
                            type="text" 
                            value={selectedItem.color}
                            onChange={(e) => updateSelectedField("color", e.target.value)}
                            className="w-full border-0 bg-transparent text-xs p-1 focus:ring-0 focus:outline-none font-mono text-center uppercase"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Mask Background Color Config */}
                    <div className="space-y-1.5">
                      <label className="text-[10px] text-zinc-400 font-bold uppercase">Mask Background Color</label>
                      <div className="flex items-center border rounded-lg bg-zinc-50 dark:bg-zinc-900 overflow-hidden relative px-2">
                        <input 
                          type="color" 
                          value={selectedItem.backgroundColor || "#ffffff"}
                          onChange={(e) => updateSelectedField("backgroundColor", e.target.value)}
                          className="w-6 h-6 border-0 bg-transparent cursor-pointer rounded overflow-hidden"
                        />
                        <input 
                          type="text" 
                          value={selectedItem.backgroundColor || "#ffffff"}
                          onChange={(e) => updateSelectedField("backgroundColor", e.target.value)}
                          className="w-full border-0 bg-transparent text-[11px] p-1.5 focus:ring-0 focus:outline-none font-mono text-center uppercase"
                        />
                      </div>
                    </div>

                    {/* Font Family selector */}
                    <div className="space-y-1.5">
                      <label className="text-[10px] text-zinc-400 font-bold uppercase">Font Family</label>
                      <select 
                        value={selectedItem.fontFamily.toLowerCase().includes("times") ? "Times" :
                               selectedItem.fontFamily.toLowerCase().includes("courier") ? "Courier" : "Helvetica"}
                        onChange={(e) => updateSelectedField("fontFamily", e.target.value)}
                        className="w-full p-2 bg-zinc-50 dark:bg-zinc-900 border rounded-lg text-xs"
                      >
                        <option value="Helvetica">Helvetica (Sans-Serif)</option>
                        <option value="Times">Times-Roman (Serif)</option>
                        <option value="Courier">Courier (Monospace)</option>
                      </select>
                    </div>

                    {/* OCR confidence report if present */}
                    {selectedItem.confidence !== undefined && (
                      <div className="p-3 bg-zinc-50 dark:bg-zinc-900/60 rounded-xl border border-dashed text-xs space-y-1">
                        <div className="text-[10px] text-zinc-400 font-bold uppercase">OCR Confidence Rating</div>
                        <div className="flex items-center justify-between">
                          <span className="font-semibold">{selectedItem.confidence}% Confidence</span>
                          <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
                            selectedItem.confidence >= 85 ? "bg-green-600/10 text-green-600" :
                            selectedItem.confidence >= 60 ? "bg-amber-600/10 text-amber-600" :
                            "bg-red-600/10 text-red-600"
                          }`}>
                            {selectedItem.confidence >= 85 ? "High" :
                             selectedItem.confidence >= 60 ? "Medium" : "Low"}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Duplicate / Redact Actions */}
                    <div className="grid grid-cols-2 gap-2 pt-2">
                      <button 
                        onClick={duplicateSelectedTextItem}
                        className="flex items-center justify-center gap-1.5 py-2 border rounded-lg text-xs font-semibold text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-900"
                      >
                        <Copy className="h-3.5 w-3.5" /> Duplicate
                      </button>
                      <button 
                        onClick={deleteSelectedTextItem}
                        className="flex items-center justify-center gap-1.5 py-2 bg-red-600/10 hover:bg-red-600/20 text-red-600 border border-red-600/20 rounded-lg text-xs font-semibold"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Redact
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="h-full flex flex-col items-center justify-center text-center text-zinc-400 dark:text-zinc-600 p-4 space-y-2">
                    <Info className="h-8 w-8 text-zinc-300 dark:text-zinc-800" />
                    <span className="text-xs">Select any text element on the page, or double-click to modify its values.</span>
                  </div>
                )}
              </div>
            </aside>
          </>
        )}
      </div>
    </div>
  );
}

export default App;
