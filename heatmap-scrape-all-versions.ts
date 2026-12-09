import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type APIRequestContext, type Response } from '@playwright/test';

function readPositiveIntegerEnv(name: string, fallback: number): number {
  const value = process.env[name];
  if (value === undefined) {
    return fallback;
  }
  const parsedValue = Number(value);
  if (
    !/^\d+$/.test(value) ||
    parsedValue < 1 ||
    !Number.isSafeInteger(parsedValue)
  ) {
    throw new Error(`${name} must be a positive integer; received "${value}".`);
  }
  return parsedValue;
}

const setId = process.env.SET_ID ?? '17'; // Interchangable, can be changed to another value
const firstBaseId = readPositiveIntegerEnv('FIRST_BASE_ID', 10); // Interchangable, can be changed to another value based on start base ID
const lastBaseId = readPositiveIntegerEnv('LAST_BASE_ID', 39); // Interchangable, can be changed to another value based on end base ID
const baseIdsValue = process.env.BASE_IDS;
const outputDir = process.env.OUTPUT_DIR ?? 'NAME HERE'; // Interchangable, can be changed to another value
const offlineHeatmapPath =
  'test_1/localhost_8182/juxta/javascripts/heatmap.js';
const sourceUrl = 'http://localhost:8182/juxta';
if (!/^\d+$/.test(setId)) {
  throw new Error(`SET_ID must contain only digits; received "${setId}".`);
}
if (baseIdsValue === undefined && firstBaseId > lastBaseId) {
  throw new Error(
    `FIRST_BASE_ID (${firstBaseId}) must not exceed LAST_BASE_ID (${lastBaseId}).`,
  );
}
const savedPages =
  baseIdsValue === undefined
    ? Array.from(
        { length: lastBaseId - firstBaseId + 1 },
        (_, index) => String(firstBaseId + index),
      )
    : baseIdsValue.split(',');
if (
  savedPages.length === 0 ||
  savedPages.some(
    (baseId) =>
      !/^\d+$/.test(baseId) ||
      Number(baseId) < 1 ||
      !Number.isSafeInteger(Number(baseId)),
  ) ||
  new Set(savedPages).size !== savedPages.length
) {
  throw new Error(
    `BASE_IDS must be a comma-separated list of unique positive integers; received "${baseIdsValue}".`,
  );
}

type FragmentResponse = {
  groupAnnotation: string;
  fragments: Array<{
    witnessId: number;
    witnessName: string;
    typeSymbol: string;
    fragment: string;
    note: string;
    range: { start: number; end: number };
  }>;
};

type PageData = {
  ajaxBaseUrl: string;
  fragmentSegment: string;
  setId: string;
  baseId: string;
  witnessFilter: string;
  ranges: string[];
  witnessIds: string[];
};

type HeatmapSnapshot = {
  frequencies: Record<string, number>;
  heatClasses: Record<string, string>;
  entries: Array<{ range: string; frequency: number; heatClass: string }>;
};

type HeatmapMerge = {
  range: string;
  sourceRanges: string[];
  originalFrequency: number;
  frequency: number;
  heatClass: string;
};

type HeatmapMetadata = {
  originalFrequencies: Record<string, number>;
  frequencyDeltas: Record<string, Record<string, number>>;
  heatClasses: Record<string, string>;
  mergesByWitness: Record<string, HeatmapMerge[]>;
  additionalRanges: string[];
};

type SavedPage = {
  baseId: string;
  html: string;
  rangeCount: number;
  fragmentCount: number;
};

function isFragmentResponse(value: unknown): value is FragmentResponse {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const response = value as Partial<FragmentResponse>;
  return (
    typeof response.groupAnnotation === 'string' &&
    Array.isArray(response.fragments)
  );
}

function localAssetPath(resourceUrl: URL, resourceType: string): string {
  const host = resourceUrl.host.replace(/[^a-zA-Z0-9.-]/g, '_');
  let pathname = resourceUrl.pathname.replace(/^\/+/, '');

  if (!pathname || pathname.endsWith('/')) {
    pathname += 'index';
  }

  if (!path.posix.extname(pathname)) {
    const extension =
      resourceType === 'stylesheet'
        ? '.css'
        : resourceType === 'script'
          ? '.js'
          : '';
    pathname += extension;
  }

  if (resourceUrl.search) {
    const extension = path.posix.extname(pathname);
    const suffix = createHash('sha1')
      .update(resourceUrl.search)
      .digest('hex')
      .slice(0, 8);
    pathname = `${pathname.slice(0, -extension.length)}-${suffix}${extension}`;
  }

  return path.posix.join('assets', host, pathname);
}

async function saveAsset(
  assetUrl: string,
  resourceType: string,
  request: APIRequestContext,
  resourcePaths: Map<string, string>,
): Promise<string> {
  const existingPath = resourcePaths.get(assetUrl);
  if (existingPath) {
    return existingPath;
  }

  const response = await request.get(assetUrl);
  if (!response.ok()) {
    throw new Error(
      `Failed to download asset ${assetUrl}: HTTP ${response.status()}`,
    );
  }

  const targetPath = localAssetPath(new URL(assetUrl), resourceType);
  await mkdir(path.dirname(path.join(outputDir, targetPath)), {
    recursive: true,
  });
  const body =
    resourceType === 'stylesheet'
      ? await response.text()
      : await response.body();
  await writeFile(path.join(outputDir, targetPath), body);
  resourcePaths.set(assetUrl, targetPath);
  return targetPath;
}

async function saveResponseAsset(
  response: Response,
  request: APIRequestContext,
  resourcePaths: Map<string, string>,
): Promise<void> {
  const resourceType = response.request().resourceType();
  if (resourceType === 'document') {
    return;
  }

  const assetUrl = response.url();
  if (resourcePaths.has(assetUrl)) {
    return;
  }

  const resourceUrl = new URL(assetUrl);
  const targetPath = localAssetPath(resourceUrl, resourceType);
  let body: string | Buffer;

  if (resourceType === 'stylesheet') {
    const css = await response.text();
    const references = Array.from(
      css.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g),
      (match) => match[2],
    );

    for (const reference of references) {
      if (
        !reference ||
        reference.startsWith('data:') ||
        reference.startsWith('#')
      ) {
        continue;
      }

      const referencedUrl = new URL(reference, assetUrl).href;
      if (!resourcePaths.has(referencedUrl)) {
        await saveAsset(
          referencedUrl,
          'image',
          request,
          resourcePaths,
        );
      }
    }

    body = css.replace(
      /url\(\s*(['"]?)(.*?)\1\s*\)/g,
      (match, quote: string, reference: string) => {
        const referencedUrl = new URL(reference, assetUrl).href;
        const localPath = resourcePaths.get(referencedUrl);
        if (!localPath) {
          return match;
        }

        let relativePath = path.posix.relative(
          path.posix.dirname(targetPath),
          localPath,
        );
        if (!relativePath.startsWith('.')) {
          relativePath = `./${relativePath}`;
        }
        return `url(${quote}${relativePath}${quote})`;
      },
    );
  } else {
    body = await response.body();
  }

  await mkdir(path.dirname(path.join(outputDir, targetPath)), {
    recursive: true,
  });
  await writeFile(path.join(outputDir, targetPath), body);
  resourcePaths.set(assetUrl, targetPath);
}

async function collectPageData(
  page: import('@playwright/test').Page,
): Promise<PageData> {
  return page.evaluate<PageData>(`(() => {
    const text = (selector) =>
      document.querySelector(selector)?.textContent?.trim() ?? '';

    return {
      ajaxBaseUrl: text('#ajax-base-url'),
      fragmentSegment: text('#fragment-segment'),
      setId: text('#setId'),
      baseId: text('#baseId'),
      witnessFilter: text('#witness-filter'),
      ranges: Array.from(document.querySelectorAll('.heatmap'))
        .map((element) => element.getAttribute('juxta:range'))
        .filter((range) => range !== null),
      witnessIds: Array.from(document.querySelectorAll('.visibility-toggle'))
        .map((element) => element.id.replace(/^toggle-/, ''))
        .filter((witnessId) => /^\\d+$/.test(witnessId) && witnessId !== text('#baseId')),
    };
  })()`);
}

async function loadPageData(
  page: import('@playwright/test').Page,
  pageUrl: string,
  baseId: string,
  action: 'scraping' | 'refreshing',
): Promise<PageData> {
  let pageData: PageData | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.goto(pageUrl, { waitUntil: 'networkidle' });
    pageData = await collectPageData(page);
    if (
      pageData.setId === setId &&
      pageData.baseId === baseId &&
      pageData.fragmentSegment &&
      pageData.ajaxBaseUrl
    ) {
      return pageData;
    }

    if (
      (pageData.setId && pageData.setId !== setId) ||
      (pageData.baseId && pageData.baseId !== baseId)
    ) {
      break;
    }
    if (attempt < 2) {
      await page.waitForTimeout(500);
    }
  }

  throw new Error(
    `Unexpected page configuration while ${action} base ${baseId}: ${JSON.stringify(pageData)}.`,
  );
}

function parseHeatmapSnapshot(html: string): HeatmapSnapshot {
  const frequencies: Record<string, number> = {};
  const heatClasses: Record<string, string> = {};
  const entries: HeatmapSnapshot['entries'] = [];
  const tags = html.matchAll(
    /<span\b[^>]*class=["']heatmap\s+heat\d+["'][^>]*>/g,
  );

  for (const [tag] of tags) {
    const range = /\bjuxta:range=["']([^"']*)["']/.exec(tag)?.[1];
    const frequencyValue = /\bjuxta:diff-freq=["']([^"']*)["']/.exec(tag)?.[1];
    const heatClass = /\bclass=["']heatmap\s+(heat\d+)["']/.exec(tag)?.[1];
    if (range === undefined || frequencyValue === undefined || !heatClass) {
      continue;
    }

    const frequency = Number(frequencyValue);
    if (!Number.isFinite(frequency)) {
      throw new Error(`Invalid heatmap frequency ${frequencyValue} for range ${range}.`);
    }

    frequencies[range] = (frequencies[range] ?? 0) + frequency;
    entries.push({ range, frequency, heatClass });
    const classKey = String(frequency);
    const existingClass = heatClasses[classKey];
    if (existingClass && existingClass !== heatClass) {
      throw new Error(
        `Juxta assigns conflicting heat classes to frequency ${frequency}.`,
      );
    }
    heatClasses[classKey] = heatClass;
  }

  return { frequencies, heatClasses, entries };
}

async function collectHeatmapMetadata(
  page: import('@playwright/test').Page,
  pageData: PageData,
  pageUrl: string,
): Promise<HeatmapMetadata> {
  const original = parseHeatmapSnapshot(await page.content());
  const frequencyDeltas: Record<string, Record<string, number>> = {};
  const mergesByWitness: Record<string, HeatmapMerge[]> = {};
  const heatClasses = { ...original.heatClasses };
  const filteredSnapshots: Record<string, HeatmapSnapshot> = {};
  let nextWitnessIndex = 0;

  const worker = async () => {
    while (nextWitnessIndex < pageData.witnessIds.length) {
      const witnessId = pageData.witnessIds[nextWitnessIndex];
      nextWitnessIndex += 1;

      const filteredUrl = new URL(pageUrl);
      filteredUrl.searchParams.set('filter', witnessId);
      const response = await page.request.get(filteredUrl.toString());
      if (!response.ok()) {
        throw new Error(
          `Failed to fetch heatmap with witness ${witnessId} hidden for base ${pageData.baseId}: HTTP ${response.status()}`,
        );
      }

      const filtered = parseHeatmapSnapshot(await response.text());
      filteredSnapshots[witnessId] = filtered;
      const filteredRanges = new Map<string, HeatmapSnapshot['entries']>();
      for (const entry of filtered.entries) {
        const entries = filteredRanges.get(entry.range) ?? [];
        entries.push(entry);
        filteredRanges.set(entry.range, entries);
      }

      const merges: HeatmapMerge[] = [];
      for (const [range, entries] of filteredRanges) {
        if (Object.prototype.hasOwnProperty.call(original.frequencies, range)) {
          continue;
        }

        const [start, end] = range.split(',').map(Number);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
          continue;
        }
        const intervals = Object.keys(original.frequencies)
          .map((sourceRange) => {
            const [sourceStart, sourceEnd] = sourceRange.split(',').map(Number);
            return { range: sourceRange, start: sourceStart, end: sourceEnd };
          })
          .filter(
            (interval) =>
              interval.start >= start &&
              interval.end <= end &&
              interval.start < interval.end,
          )
          .sort((first, second) => first.start - second.start);
        const sourceRanges: string[] = [];
        let cursor = start;
        for (const interval of intervals) {
          if (interval.start !== cursor) {
            continue;
          }
          sourceRanges.push(interval.range);
          cursor = interval.end;
          if (cursor === end) {
            break;
          }
        }
        if (cursor !== end || sourceRanges.length < 2) {
          continue;
        }

        merges.push({
          range,
          sourceRanges,
          originalFrequency: sourceRanges.reduce(
            (sum, sourceRange) => sum + original.frequencies[sourceRange],
            0,
          ),
          frequency: entries.reduce((sum, entry) => sum + entry.frequency, 0),
          heatClass: entries[0].heatClass,
        });
      }
      if (merges.length > 0) {
        mergesByWitness[witnessId] = merges;
      }

      const deltas: Record<string, number> = {};
      for (const [range, originalFrequency] of Object.entries(
        original.frequencies,
      )) {
        const delta = originalFrequency - (filtered.frequencies[range] ?? 0);
        if (delta !== 0) {
          deltas[range] = delta;
        }
      }
      frequencyDeltas[witnessId] = deltas;

      for (const [frequency, heatClass] of Object.entries(filtered.heatClasses)) {
        const existingClass = heatClasses[frequency];
        if (existingClass && existingClass !== heatClass) {
          throw new Error(
            `Juxta assigns conflicting heat classes to frequency ${frequency} for base ${pageData.baseId}.`,
          );
        }
        heatClasses[frequency] = heatClass;
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(6, pageData.witnessIds.length) }, worker),
  );

  const uniqueMerges = new Map<string, HeatmapMerge>();
  for (const merges of Object.values(mergesByWitness)) {
    for (const merge of merges) {
      uniqueMerges.set(merge.range, merge);
    }
  }
  for (const merge of uniqueMerges.values()) {
    original.frequencies[merge.range] = merge.originalFrequency;
    for (const [witnessId, snapshot] of Object.entries(filteredSnapshots)) {
      const [start, end] = merge.range.split(',').map(Number);
      const filteredFrequency = snapshot.entries.reduce((sum, entry) => {
        const [entryStart, entryEnd] = entry.range.split(',').map(Number);
        return entryStart >= start && entryEnd <= end
          ? sum + entry.frequency
          : sum;
      }, 0);
      frequencyDeltas[witnessId][merge.range] =
        merge.originalFrequency - filteredFrequency;
    }
  }

  return {
    originalFrequencies: original.frequencies,
    frequencyDeltas,
    heatClasses,
    mergesByWitness,
    additionalRanges: [
      ...new Set(
        Object.values(mergesByWitness).flatMap((merges) =>
          merges.map((merge) => merge.range),
        ),
      ),
    ],
  };
}

async function collectFragments(
  page: import('@playwright/test').Page,
  pageData: PageData,
): Promise<{ data: Record<string, FragmentResponse>; count: number }> {
  const filter = pageData.witnessFilter.replace(/[\[\]\s]/g, '');
  const endpoint = new URL(
    `${pageData.setId}${pageData.fragmentSegment}`,
    pageData.ajaxBaseUrl.endsWith('/')
      ? pageData.ajaxBaseUrl
      : `${pageData.ajaxBaseUrl}/`,
  );
  const uniqueRanges = [...new Set(pageData.ranges)];
  if (uniqueRanges.length === 0) {
    throw new Error(`No highlighted ranges found for base ${pageData.baseId}.`);
  }

  const data: Record<string, FragmentResponse> = {};
  let nextRangeIndex = 0;
  const worker = async () => {
    while (nextRangeIndex < uniqueRanges.length) {
      const range = uniqueRanges[nextRangeIndex];
      nextRangeIndex += 1;

      const params = new URLSearchParams({
        range,
        base: pageData.baseId,
      });
      if (filter) {
        params.set('filter', filter);
      }

      const response = await page.request.get(`${endpoint}?${params}`);
      if (!response.ok()) {
        throw new Error(
          `Failed to fetch base ${pageData.baseId}, range ${range}: HTTP ${response.status()}`,
        );
      }

      const responseData: unknown = await response.json();
      if (!isFragmentResponse(responseData)) {
        throw new Error(
          `Unexpected response for base ${pageData.baseId}, range ${range}.`,
        );
      }

      const key = [
        pageData.setId,
        pageData.baseId,
        range,
        filter,
      ].join('|');
      data[key] = responseData;
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(6, uniqueRanges.length) }, worker),
  );
  return {
    data,
    count: uniqueRanges.length,
  };
}

function makeBaseNavigation(currentBaseId: string): string {
  const links = savedPages
    .map((baseId) => {
      const current = baseId === currentBaseId;
      const label = current
        ? `<strong aria-current="page">Base ${baseId}</strong>`
        : `<a href="base-${baseId}.html">Base ${baseId}</a>`;
      return `<li>${label}</li>`;
    })
    .join('\n');

  return `<nav aria-label="Offline comparison bases" style="padding: 10px 16px; background: #f2f2f2; font: 14px sans-serif"><strong>Offline bases:</strong><ul style="display: flex; flex-wrap: wrap; gap: 8px 14px; list-style: none; margin: 8px 0 0; padding: 0">${links}</ul></nav>`;
}

function makeOfflinePage(
  sourceHtml: string,
  baseId: string,
  resourcePaths: Map<string, string>,
): string {
  let html = sourceHtml;

  for (const [resourceUrl, localPath] of [...resourcePaths].sort(
    ([first], [second]) => second.length - first.length,
  )) {
    html = html.replaceAll(resourceUrl, localPath);
  }

  html = html.replace(
    /href="https?:\/\/localhost:8182\/juxta[^"]*"/g,
    'href="#"',
  );

  const relativeDataPath = `data/base-${baseId}.js`;
  const relativeHeatmapPath =
    'assets/localhost_8182/juxta/javascripts/heatmap.js';
  html = html.replace(
    new RegExp(
      `(<script\\b[^>]*src="[^"]*${relativeHeatmapPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>\\s*<\\/script>)`,
    ),
    `<script>window.JuxtaOfflinePages = ${JSON.stringify(
      Object.fromEntries(
        savedPages.map((id) => [id, `base-${id}.html`]),
      ),
    )};</script>\n<script src="${relativeDataPath}"></script>\n$1`,
  );

  if (!html.includes(`src="${relativeDataPath}"`)) {
    throw new Error(`Could not add offline data script for base ${baseId}.`);
  }

  return html.replace(/<body([^>]*)>/i, `<body$1>\n${makeBaseNavigation(baseId)}`);
}

async function runScraper() {
  await mkdir(path.join(outputDir, 'data'), { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const resourcePaths = new Map<string, string>();
  const savedPagesData: SavedPage[] = [];

  try {
    const page = await browser.newPage();
    let responses: Response[] = [];
    page.on('response', (response) => {
      const type = response.request().resourceType();
      if (
        response.ok() &&
        ['document', 'stylesheet', 'script', 'image', 'font'].includes(type)
      ) {
        responses.push(response);
      }
    });

    for (const baseId of savedPages) {
      const pageUrl = `${sourceUrl}/public/set/${setId}/view?mode=heatmap&base=${baseId}&by=date&order=desc`;
      responses = [];
      const pageData = await loadPageData(page, pageUrl, baseId, 'scraping');

      for (const response of responses) {
        await saveResponseAsset(response, page.request, resourcePaths);
      }

      const heatmapMetadata = await collectHeatmapMetadata(
        page,
        pageData,
        pageUrl,
      );
      pageData.ranges.push(...heatmapMetadata.additionalRanges);
      const fragments = await collectFragments(page, pageData);
      const dataPath = path.join(outputDir, 'data', `base-${baseId}.js`);
      await writeFile(
        dataPath,
        `window.JuxtaOfflineFragments = ${JSON.stringify(fragments.data)};\n` +
          `window.JuxtaOfflineHeatmapData = ${JSON.stringify(heatmapMetadata)};\n`,
      );

      savedPagesData.push({
        baseId,
        html: await page.content(),
        rangeCount: fragments.count,
        fragmentCount: Object.values(fragments.data).reduce(
          (total, response) => total + response.fragments.length,
          0,
        ),
      });

      console.log(
        `Base ${baseId}: saved ${fragments.count} ranges and ${savedPagesData[savedPagesData.length - 1].fragmentCount} witness fragments`,
      );
    }

    const onlineHeatmapPath = resourcePaths.get(
      `${sourceUrl}/javascripts/heatmap.js`,
    );
    if (!onlineHeatmapPath) {
      throw new Error('The Juxta heatmap JavaScript was not captured.');
    }
    await writeFile(
      path.join(outputDir, onlineHeatmapPath),
      await readFile(offlineHeatmapPath),
    );

    for (const savedPage of savedPagesData) {
      await writeFile(
        path.join(outputDir, `base-${savedPage.baseId}.html`),
        makeOfflinePage(savedPage.html, savedPage.baseId, resourcePaths),
      );
    }

    const indexLinks = savedPagesData
      .map(
        ({ baseId, rangeCount, fragmentCount }) =>
          `<li><a href="base-${baseId}.html">Base ${baseId}</a> — ${rangeCount} highlighted ranges, ${fragmentCount} witness fragments</li>`,
      )
      .join('\n');
    await writeFile(
      path.join(outputDir, 'index.html'),
      `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Juxta set ${setId} offline archive</title></head>
<body>
<h1>Juxta set ${setId} offline archive</h1>
<p>Open a base page to browse its saved highlighted comparisons. Use the base links on each page to switch versions.</p>
<ul>${indexLinks}</ul>
</body>
</html>`,
    );

    await writeFile(
      path.join(outputDir, 'manifest.json'),
      JSON.stringify(
        {
          setId,
          bases: savedPagesData.map(
            ({ baseId, rangeCount, fragmentCount }) => ({
              baseId,
              page: `base-${baseId}.html`,
              data: `data/base-${baseId}.js`,
              rangeCount,
              fragmentCount,
            }),
          ),
          assets: Object.fromEntries(resourcePaths),
        },
        null,
        2,
      ),
    );
  } finally {
    await browser.close();
  }

  console.log(
    `Saved ${savedPagesData.length} offline base pages to ${outputDir}/index.html`,
  );
}

async function refreshSavedData() {
  await mkdir(path.join(outputDir, 'data'), { recursive: true });
  const browser = await chromium.launch({ headless: true });

  try {
    const page = await browser.newPage();
    for (const baseId of savedPages) {
      const pageUrl = `${sourceUrl}/public/set/${setId}/view?mode=heatmap&base=${baseId}&by=date&order=desc`;
      const pageData = await loadPageData(page, pageUrl, baseId, 'refreshing');

      const heatmapMetadata = await collectHeatmapMetadata(
        page,
        pageData,
        pageUrl,
      );
      pageData.ranges.push(...heatmapMetadata.additionalRanges);
      const fragments = await collectFragments(page, pageData);
      const dataPath = path.join(outputDir, 'data', `base-${baseId}.js`);
      await writeFile(
        dataPath,
        `window.JuxtaOfflineFragments = ${JSON.stringify(fragments.data)};\n` +
          `window.JuxtaOfflineHeatmapData = ${JSON.stringify(heatmapMetadata)};\n`,
      );

      const fragmentCount = Object.values(fragments.data).reduce(
        (total, response) => total + response.fragments.length,
        0,
      );
      console.log(
        `Base ${baseId}: refreshed ${fragments.count} ranges, ${fragmentCount} witness fragments, and ${pageData.witnessIds.length} visibility filters`,
      );
    }
  } finally {
    await browser.close();
  }

  console.log(`Refreshed only offline comparison data in ${outputDir}/data.`);
}

const run = process.argv.includes('--data-only')
  ? refreshSavedData
  : runScraper;
run().catch((error: unknown) => {
  console.error('Unable to scrape the full comparison set:', error);
  process.exitCode = 1;
});
