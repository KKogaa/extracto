import type { CheerioAPI } from 'cheerio';

const STOP_STATUSES = new Set([401, 403, 429]);
const GONE_STATUSES = new Set([404, 410]);

const BLOCK_SELECTORS = [
  'input[type="password"]',
  '[class*="captcha" i]',
  '[id*="captcha" i]',
  '[src*="captcha" i]',
  'iframe[src*="recaptcha" i]',
  'iframe[src*="hcaptcha" i]',
  'iframe[src*="challenges.cloudflare" i]',
  '.cf-turnstile',
  '#challenge-form',
  '#cf-challenge-running',
].join(', ');

const CHALLENGE_TEXT =
  /\b(?:just a moment|checking your browser|attention required|verify you are human|access denied|robot check)\b/i;

export function isStopStatus(statusCode: number | undefined): boolean {
  return statusCode !== undefined && STOP_STATUSES.has(statusCode);
}

export function isGoneStatus(statusCode: number | undefined): boolean {
  return statusCode !== undefined && GONE_STATUSES.has(statusCode);
}

export function isLoginPath(url: string, loginPaths: RegExp): boolean {
  if (!URL.canParse(url)) return false;
  return loginPaths.test(new URL(url).pathname);
}

export function hasBlockSign($: CheerioAPI): boolean {
  if ($(BLOCK_SELECTORS).length > 0) return true;
  const title = $('title').text();
  if (CHALLENGE_TEXT.test(title)) return true;
  const body = $('body').text().slice(0, 2_000);
  return CHALLENGE_TEXT.test(body);
}

export function hasLoginOrCaptchaMark($: CheerioAPI): { passwordField: boolean; captchaMark: boolean; challengeText: boolean } {
  return {
    passwordField: $('input[type="password"]').length > 0,
    captchaMark:
      $('[class*="captcha" i], [id*="captcha" i], [src*="captcha" i], iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="challenges.cloudflare" i], .cf-turnstile, #challenge-form, #cf-challenge-running').length > 0,
    challengeText: CHALLENGE_TEXT.test($('title').text()) || CHALLENGE_TEXT.test($('body').text().slice(0, 2_000)),
  };
}
