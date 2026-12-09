import { createHash } from 'node:crypto';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Response } from '@playwright/test';

const url =
  'http://localhost:8182/juxta/public/set/17/view?mode=heatmap&base=12&by=date&order=desc'; // Interchangable, base can be changed to another value
const outputDir = 'NAME HERE';
const offlineHeatmapPath =
  'test_1/localhost_8182/juxta/javascripts/heatmap.js';

async function runScraper() {
  const browser = await chromium.launch({ headless: true });

  try {
    const page = await browser.newPage();
    const responses: Response[] = [];

    page.on('response', (response) => {
      const type = response.request().resourceType();
      if (
        response.ok() &&
        ['document', 'stylesheet', 'script', 'image', 'font'].includes(type)
      ) {
        responses.push(response);
      }
    });

    await page.goto(url, { waitUntil: 'networkidle' });

    const manifest: Record<string, string> = {};

    for (const response of responses) {
      const type = response.request().resourceType();
      const resourceUrl = new URL(response.url());
      const host = resourceUrl.host.replace(/[^a-zA-Z0-9.-]/g, '_');

      let relativePath = resourceUrl.pathname.replace(/^\/+/, '');
      if (!relativePath || relativePath.endsWith('/')) {
        relativePath += 'index';
      }

      const extension = type === 'document' ? '.html' : type === 'stylesheet' ? '.css' : '.js';
      if (!path.extname(relativePath)) {
        relativePath += extension;
      }

      if (resourceUrl.search) {
        const ext = path.extname(relativePath);
        const suffix = createHash('sha1')
          .update(resourceUrl.search)
          .digest('hex')
          .slice(0, 8);
        relativePath = `${relativePath.slice(0, -ext.length)}-${suffix}${ext}`;
      }

      const filePath = path.join(outputDir, host, relativePath);
      await mkdir(path.dirname(filePath), { recursive: true });
      const body =
        type === 'stylesheet'
          ? Buffer.from(
              (await response.text()).replace(
                /url\((['"]?)\/juxta\//g,
                'url($1../',
              ),
            )
          : await response.body();
      await writeFile(filePath, body);

      manifest[response.url()] = path.relative(outputDir, filePath);
    }

    for (const stylesheet of responses.filter(
      (response) => response.request().resourceType() === 'stylesheet',
    )) {
      const css = await stylesheet.text();
      const references = Array.from(
        css.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g),
        (match) => match[2],
      );

      for (const reference of references) {
        if (!reference || reference.startsWith('data:') || reference.startsWith('#')) {
          continue;
        }

        const assetUrl = new URL(reference, stylesheet.url()).href;
        if (manifest[assetUrl]) {
          continue;
        }

        const assetResponse = await page.request.get(assetUrl);
        if (!assetResponse.ok()) {
          throw new Error(
            `Failed to download stylesheet asset ${assetUrl}: HTTP ${assetResponse.status()}`,
          );
        }

        const resourceUrl = new URL(assetUrl);
        const host = resourceUrl.host.replace(/[^a-zA-Z0-9.-]/g, '_');
        const relativePath = resourceUrl.pathname.replace(/^\/+/, '');
        const filePath = path.join(outputDir, host, relativePath);
        await mkdir(path.dirname(filePath), { recursive: true });
        await writeFile(filePath, await assetResponse.body());
        manifest[assetUrl] = path.relative(outputDir, filePath);
      }
    }

    const heatmapUrl = 'http://localhost:8182/juxta/javascripts/heatmap.js';
    const localHeatmapPath = manifest[heatmapUrl];
    if (!localHeatmapPath) {
      throw new Error('The heatmap script was not captured.');
    }

    await copyFile(
      offlineHeatmapPath,
      path.join(outputDir, localHeatmapPath),
    );

    let html = await page.content();
    for (const [resourceUrl, localPath] of Object.entries(manifest)) {
      html = html.replaceAll(resourceUrl, localPath);
    }

    const offlineDataPath = path.join(
      outputDir,
      'localhost_8182/juxta/javascripts/offline-fragments.js',
    );
    const relativeOfflineDataPath = path.relative(
      outputDir,
      offlineDataPath,
    );
    html = html.replace(
      /(<script[^>]+src="[^"]*heatmap\.js"[^>]*><\/script>)/,
      `<script src="${relativeOfflineDataPath}"></script>\n        $1`,
    );
    html = html.replace(
      '<body>',
      '<body>\n        <p style="padding: 8px 16px">Offline comparison base: v2. <a href="../test_1/localhost_8182/juxta/public/set/17/version1.html">Open the saved v1-based view</a>.</p>',
    );

    await writeFile(path.join(outputDir, 'version2.html'), html);
    await writeFile(
      path.join(outputDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
    );

    console.log(
      `Saved ${responses.length} document, CSS, and JS responses to ${path.join(outputDir, 'version2.html')}`,
    );
  } finally {
    await browser.close();
  }
}

runScraper();