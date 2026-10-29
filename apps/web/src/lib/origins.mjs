/** An https origin from the environment, or null. Shared by the page and its CSP. */
export const originOf = (value) => {
  try {
    const input = String(value ?? '').trim();
    const url = new URL(input);
    return /^https:\/\//i.test(input) &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
      ? url.origin
      : null;
  } catch {
    return null;
  }
};

/** A local logo path or an https URL on the site or configured logo CDN; otherwise use the letter fallback. */
export const logoSrcOf = (src, logoOrigin, siteOrigin) => {
  if (!src) return null;
  try {
    if (src.startsWith('/') && !src.startsWith('//')) {
      const url = new URL(src, 'https://local.invalid');
      return url.origin === 'https://local.invalid' && !url.pathname.startsWith('//')
        ? `${url.pathname}${url.search}${url.hash}`
        : null;
    }
    const url = new URL(src);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      [originOf(logoOrigin), originOf(siteOrigin)].includes(url.origin)
      ? url.href
      : null;
  } catch {
    return null;
  }
};
