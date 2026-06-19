const puppeteer = require('puppeteer');
const path = require('path');

(async () => {
  try {
    const browser = await puppeteer.launch({ headless: true });
    const page = await browser.newPage();
    const filePath = path.resolve(__dirname, 'costing-template-gu.html');

    await page.goto(`file://${filePath}`, { waitUntil: 'networkidle0' });

    // I put it in the E:\Du_pro root so it's super easy to find
    const outputPath = path.resolve('E:\\Du_pro\\AI_Costing_Report_Gujarati.pdf');
    await page.pdf({
      path: outputPath,
      format: 'A4',
      printBackground: true,
      margin: {
        top: '20px',
        bottom: '20px',
        left: '20px',
        right: '20px'
      }
    });

    console.log(`PDF generated successfully at: ${outputPath}`);
    await browser.close();
  } catch (error) {
    console.error('Error generating PDF:', error);
  }
})();
