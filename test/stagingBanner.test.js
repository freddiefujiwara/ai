import { describe, it, expect } from 'vitest';
import { isStagingBuild, productionUrl, showStagingBanner, STAGING_LINKS } from '../src/staging-banner.js';

describe('staging banner', () => {
  it('is staging only when VITE_STAGING is "1"', () => {
    expect(isStagingBuild({ VITE_STAGING: '1' })).toBe(true);
    expect(isStagingBuild({ VITE_STAGING: '0' })).toBe(false);
    expect(isStagingBuild({})).toBe(false);
    expect(isStagingBuild(null)).toBe(false);
  });

  it('derives the production root from the staging base', () => {
    expect(productionUrl({ BASE_URL: '/ai/staging/' })).toBe('/ai/');
    expect(productionUrl({ BASE_URL: '/ai/' })).toBe('/ai/');
    expect(productionUrl({})).toBe('/');
  });

  it('renders a banner with all staging links and a production link first in the body', () => {
    document.body.innerHTML = '<main id="app"></main>';
    const el = showStagingBanner(document);
    expect(document.body.firstChild).toBe(el);
    expect(el.textContent).toContain('STAGING');
    const links = [...el.querySelectorAll('a')];
    expect(links).toHaveLength(STAGING_LINKS.length + 1);
    const prod = links[links.length - 1];
    expect(prod.textContent).toBe('本番');
    expect(prod.getAttribute('style')).toContain('font-weight:700');
    expect(links.some((a) => a.getAttribute('href') === '/ai/staging/')).toBe(true);
  });
});
