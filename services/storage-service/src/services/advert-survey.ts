import { load } from 'cheerio';
import { hasLoginOrCaptchaMark } from '../advert-pages/block-signs';
import { createPhotoSurvey, formatPhotoSurvey } from './photo-survey';

export interface AdvertSurveyPage {
  url: string;
  html: string;
  compressedSize?: number;
}

export interface AdvertSurveyReport {
  site: string;
  pages: number;
  passwordFieldPages: number;
  captchaMarkPages: number;
  challengeTextPages: number;
  compressedBytes: { min: number; median: number; max: number } | null;
  photoLines: string[];
}

export function surveyAdvertPages(site: string, pages: AdvertSurveyPage[]): AdvertSurveyReport {
  const photos = createPhotoSurvey(site, 'body');
  const sizes: number[] = [];
  let passwordFieldPages = 0;
  let captchaMarkPages = 0;
  let challengeTextPages = 0;

  for (const page of pages) {
    photos.addPage(page);
    if (page.compressedSize !== undefined) sizes.push(page.compressedSize);
    const marks = hasLoginOrCaptchaMark(load(page.html));
    if (marks.passwordField) passwordFieldPages++;
    if (marks.captchaMark) captchaMarkPages++;
    if (marks.challengeText) challengeTextPages++;
  }

  return {
    site,
    pages: pages.length,
    passwordFieldPages,
    captchaMarkPages,
    challengeTextPages,
    compressedBytes: minMedianMax(sizes),
    photoLines: formatPhotoSurvey(photos.report()),
  };
}

export function formatAdvertSurvey(report: AdvertSurveyReport): string[] {
  const sizeLine = report.compressedBytes
    ? `compressed bytes: min=${report.compressedBytes.min} median=${report.compressedBytes.median} max=${report.compressedBytes.max}`
    : 'compressed bytes: (none)';
  return [
    ...report.photoLines,
    sizeLine,
    `marks: password=${report.passwordFieldPages} captcha=${report.captchaMarkPages} challenge=${report.challengeTextPages}`,
  ];
}

export function minMedianMax(values: number[]): { min: number; median: number; max: number } | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  return { min: sorted[0], median, max: sorted[sorted.length - 1] };
}
