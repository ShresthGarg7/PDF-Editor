# PDF Edit Pro

PDF Edit Pro is a high-performance, client-side PDF modification and OCR editing suite built with React and Vite. It enables direct, high-precision text editing, OCR extraction, and page manipulation completely in the browser, ensuring 100% privacy and security with zero server dependencies.

---

## 🚀 Key Features

*   **Native Content Stream Modification (Method 1)**: Surgical editing of original PDF content streams. It parses low-level `BT...ET` text blocks, tokenizes stream bytes, and replaces or deletes specific `Tj`/`TJ` text operators while preserving original fonts and searchability.
*   **Intelligent Layout Reconstruction (Method 3)**: Universally edits text with custom glyph mappings, subsetted fonts, or complex layout structures. It visually masks the original text using page-aligned background color rectangles and overlays the modified text cleanly on top.
*   **Browser-Based OCR (Method 2)**: Runs local WebAssembly OCR engines to detect text layers in scanned images or documents. Generates transparent searchable text overlays to maintain select/copy/paste functionality.
*   **Dynamic Interactive Workspace**: Rich drag-and-drop mechanics, multi-handle resizing, and real-time properties inspector for editing fonts, sizing, colors, and content.
*   **Page Manipulation**: Insert blank pages, rotate layout directions, rearrange page orders, and preview thumbnail pages in real-time.

---

## 🛠️ Technology Stack

*   **Frontend Core**: React 19, Vite 8, Tailwind CSS, Framer Motion
*   **PDF Parsing & Stream Editing**: `pdf-lib` (low-level PDF content streams, objects, and raw streams)
*   **PDF Rendering & Coordinate Mapping**: `pdfjs-dist` (document viewport translation and text-layer projection)
*   **Client-Side OCR**: `tesseract.js` (WebAssembly-compiled OCR runtime)
*   **Icons**: Lucide React

---

## 📦 Getting Started

### 1. Install Dependencies
```bash
npm install
```

### 2. Run the Development Server
```bash
npm run dev
```

### 3. Build for Production
```bash
npm run build
```

---

## 📐 Editing Architecture

```
                 [ Upload PDF Document ]
                            |
           +----------------+----------------+
           |                                 |
    [ Scanned / Image ]             [ Vector / Text ]
           |                                 |
     ( OCR Engine )                 ( Content Stream Parser )
           |                                 |
           |                          Has Stream Refs?
           |                         /                \
           |                       Yes                 No
           |                       /                    \
   [ OCR Editable ]     [ Directly Editable ]   [ Reconstructed ]
  (Overlay & Search)    (Stream Substitution)    (Mask & Redraw)
```

---

## 🔒 Security & Privacy

Since PDF Edit Pro processes all operations—tokenization, decompression, OCR transcription, rendering, and rebuilding—entirely inside the browser client sandbox, **no files are uploaded to any external server**. All document data remains strictly local to the user's environment.
