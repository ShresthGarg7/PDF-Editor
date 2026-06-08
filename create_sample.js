import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import fs from 'fs';

async function main() {
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([600, 400]);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  
  page.drawText('Original Line 1: Welcome to PDF Edit Pro', {
    x: 50,
    y: 300,
    size: 20,
    font,
    color: rgb(0.1, 0.1, 0.8),
  });

  page.drawText('Original Line 2: This is standard PDF text.', {
    x: 50,
    y: 200,
    size: 14,
    font,
    color: rgb(0.2, 0.2, 0.2),
  });

  page.drawText('Original Line 3: Edit this file client-side.', {
    x: 50,
    y: 100,
    size: 14,
    font,
    color: rgb(0.3, 0.6, 0.3),
  });

  const pdfBytes = await pdfDoc.save();
  fs.writeFileSync('sample.pdf', pdfBytes);
  console.log('sample.pdf created successfully');
}

main().catch(console.error);
