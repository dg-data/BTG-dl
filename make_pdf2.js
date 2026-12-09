const PDFDocument = require('/home/runner/workspace/node_modules/.pnpm/pdfkit@0.19.1/node_modules/pdfkit');
const fs = require('fs');

const doc = new PDFDocument({ margin: 72, size: 'A4' });
const out = fs.createWriteStream('/home/runner/workspace/hozzajarulo_nyilatkozat_v2.pdf');
doc.pipe(out);

// Register Unicode fonts
doc.registerFont('Regular', '/tmp/DejaVuSans.ttf');
doc.registerFont('Bold', '/tmp/DejaVuSans-Bold.ttf');

const L = doc.page.margins.left;
const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
const d = (n) => '.'.repeat(n);

// ─── CÍM ───
doc.font('Bold').fontSize(14)
   .text('HOZZÁJÁRULÓ NYILATKOZAT', { align: 'center' });
doc.moveDown(0.3);
doc.font('Regular').fontSize(11)
   .text('pályázati anyagba betekintésről', { align: 'center' });
doc.moveDown(2);

// ─── SZEMÉLYES ADATOK ───
function dottedRow(label) {
  doc.font('Bold').fontSize(10.5).text(label + '  ', { continued: true });
  doc.font('Regular').fontSize(10.5).text(d(78), { continued: false });
  doc.moveDown(0.8);
}

dottedRow('Alulírott:');
dottedRow('Lakcím:');
dottedRow('Születési hely, idő:');

doc.moveDown(0.8);

// ─── FŐ SZÖVEG ───
doc.font('Regular').fontSize(10.5).text('mint Pályázó,');
doc.moveDown(0.8);

doc.text(
  'jelen nyilatkozat aláírásával önkéntesen és kifejezetten hozzájárulok ahhoz, hogy',
  { align: 'left' }
);
doc.moveDown(0.6);

// Munkáltató — kitölthető (volt a beégetett TEF adat)
doc.font('Bold').fontSize(10.5).text('a munkáltatóhoz:');
doc.moveDown(0.2);
doc.font('Regular').fontSize(8.5).fillColor('#666666')
   .text('(munkáltató neve és székhelye)');
doc.fillColor('#000000');
doc.moveDown(0.2);
const lx = L;
const ly1 = doc.y + 4;
doc.moveTo(lx, ly1).lineTo(lx + pageWidth, ly1).lineWidth(0.5).strokeColor('#000000').stroke();
doc.moveDown(1.0);
const ly2 = doc.y + 4;
doc.moveTo(lx, ly2).lineTo(lx + pageWidth, ly2).stroke();
doc.moveDown(1.2);

// állásra + napján — egy sorban
doc.font('Regular').fontSize(10.5)
   .text(d(42) + '  állásra  ' + d(18) + '  napján', { continued: false });
doc.font('Regular').fontSize(8.5).fillColor('#666666')
   .text('(munkakör megnevezése)                                                     (dátum)');
doc.fillColor('#000000');
doc.moveDown(0.6);

// Folytatás — pontos helyes szöveg
doc.font('Regular').fontSize(10.5).text(
  'benyújtott pályázati anyagomat a vonatkozó jogszabályok és belső szabályozó eszközök szerint erre jogosultak megismerhetik.',
  { align: 'justify' }
);

doc.moveDown(1);

// ─── VISSZAVONÁSI CLAUSULA — pontos helyes szöveg ───
doc.text(
  'Tudomásul veszem, hogy hozzájárulásomat bármikor visszavonhatom. A hozzájárulás visszavonása nem érinti a visszavonás előtt a hozzájárulás alapján végrehajtott betekintések jogszerűségét.',
  { align: 'justify' }
);

doc.moveDown(3.5);

// ─── DÁTUM + ALÁÍRÁS ───
const sigY = doc.y;
const rightX = L + pageWidth - 200;

doc.font('Regular').fontSize(10.5).text('Dátum:', L, sigY);
const dline = doc.y + 22;
doc.moveTo(L, dline).lineTo(L + 170, dline).lineWidth(0.5).stroke();
doc.font('Regular').fontSize(8.5).fillColor('#666666')
   .text('(év, hónap, nap)', L, dline + 4);
doc.fillColor('#000000');

doc.moveTo(rightX, dline).lineTo(rightX + 190, dline).stroke();
doc.font('Regular').fontSize(10)
   .text('Pályázó aláírása', rightX + 38, dline + 4);

doc.end();
out.on('finish', () => {
  console.log('PDF kész:', fs.statSync('/home/runner/workspace/hozzajarulo_nyilatkozat_v2.pdf').size, 'bájt');
});
