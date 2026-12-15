import fs from 'fs';
import path from 'path';
import sharp from 'sharp';

const IMAGES_ROOT = path.join(process.cwd(), 'wwwroot', 'images');
const SOURCE_EXTS = new Set(['.jpg', '.jpeg', '.png']);

interface ImageOptimizationReportItem {
  file: string;
  originalBytes: number;
  webpBytes: number;
  thumbBytes: number;
}

function walkImageFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkImageFiles(fullPath));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (SOURCE_EXTS.has(ext) && !entry.name.includes('_thumb.')) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

async function main() {
  const files = walkImageFiles(IMAGES_ROOT);
  const report: ImageOptimizationReportItem[] = [];
  let totalOriginal = 0;
  let totalWebp = 0;
  let totalThumbs = 0;

  for (const filePath of files) {
    const rel = path.relative(IMAGES_ROOT, filePath).replace(/\\/g, '/');
    const parsed = path.parse(filePath);
    const webpPath = path.join(parsed.dir, `${parsed.name}.webp`);
    const needsThumb =
      rel.startsWith('teachers/') ||
      rel.startsWith('slider/') ||
      rel.startsWith('gallery/');
    const thumbPath = path.join(parsed.dir, `${parsed.name}_thumb.webp`);

    const originalBuffer = fs.readFileSync(filePath);
    const originalBytes = originalBuffer.length;
    totalOriginal += originalBytes;

    const mainBuf = await sharp(originalBuffer, { failOn: 'none' })
      .rotate()
      .resize({
        width: 1600,
        height: 1600,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82, effort: 4 })
      .toBuffer();

    fs.writeFileSync(webpPath, mainBuf);
    const webpBytes = mainBuf.length;
    totalWebp += webpBytes;

    let thumbBytes = 0;
    if (needsThumb) {
      const thumbBuf = await sharp(originalBuffer, { failOn: 'none' })
        .rotate()
        .resize({
          width: 420,
          height: 420,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: 78, effort: 4 })
        .toBuffer();
      fs.writeFileSync(thumbPath, thumbBuf);
      thumbBytes = thumbBuf.length;
      totalThumbs += thumbBytes;
    }

    report.push({ file: rel, originalBytes, webpBytes, thumbBytes });
  }

  const savedBytes = totalOriginal - totalWebp;
  const savedPct = totalOriginal > 0 ? Math.round((savedBytes / totalOriginal) * 1000) / 10 : 0;

  console.log(`Processed ${report.length} static images in wwwroot/images:`);
  console.log(`- Original total: ${(totalOriginal / (1024 * 1024)).toFixed(2)} MB (${totalOriginal} bytes)`);
  console.log(`- WebP total:     ${(totalWebp / (1024 * 1024)).toFixed(2)} MB (${totalWebp} bytes)`);
  console.log(`- Saved:          ${(savedBytes / (1024 * 1024)).toFixed(2)} MB (${savedPct}%)`);
  console.log(`- Thumbs total:   ${(totalThumbs / 1024).toFixed(1)} KB (${totalThumbs} bytes)`);
}

main().catch((err) => {
  console.error('Image optimization failed:', err);
  process.exit(1);
});
