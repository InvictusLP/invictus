export const workerName = 'invictus-web-preview';

const contentTypes = {
  css: 'text/css',
  html: 'text/html; charset=utf-8',
  js: 'application/javascript',
  json: 'application/json',
  png: 'image/png',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  webp: 'image/webp',
  woff2: 'font/woff2',
};

const hex = async (text) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return new Uint8Array(digest).toHex();
};

export async function publishPreview({ request, account, assets, worker, verifier }) {
  const prefix = `/accounts/${account}/workers`;
  const script = `${prefix}/scripts/${workerName}`;
  const manifest = {};
  const files = new Map();

  for (const [path, bytes] of assets) {
    const extension = path.slice(path.lastIndexOf('.') + 1);
    const content = bytes.toBase64();
    const hash = (await hex(content + extension)).slice(0, 32);
    manifest[path] = { hash, size: bytes.byteLength };
    files.set(hash, new File([content], hash, { type: contentTypes[extension] ?? 'application/octet-stream' }));
  }

  const session = await request('POST', `${script}/assets-upload-session`, { manifest });
  let completion = session.buckets.length === 0 ? session.jwt : undefined;
  for (const bucket of session.buckets) {
    const form = new FormData();
    for (const hash of bucket) {
      const file = files.get(hash);
      if (!file) throw new Error('Cloudflare requested an unknown preview asset.');
      form.append(hash, file);
    }
    const result = await request('POST', `${prefix}/assets/upload?base64=true`, form, session.jwt);
    if (result?.jwt) completion = result.jwt;
  }
  if (!completion) throw new Error('Cloudflare did not acknowledge the complete preview asset set.');

  const metadata = {
    main_module: 'worker.mjs',
    compatibility_date: '2026-12-02',
    assets: { jwt: completion, config: { html_handling: 'none', run_worker_first: true } },
    bindings: [
      { name: 'ASSETS', type: 'assets' },
      verifier
        ? { name: 'PREVIEW_TOKEN_SHA256', type: 'secret_text', text: verifier }
        : { name: 'PREVIEW_TOKEN_SHA256', type: 'inherit' },
    ],
  };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json');
  form.append('worker.mjs', new Blob([worker], { type: 'application/javascript+module' }), 'worker.mjs');
  await request('PUT', script, form);
  await request('POST', `${script}/subdomain`, { enabled: true, previews_enabled: false });
  const { subdomain } = await request('GET', `${prefix}/subdomain`);
  return `https://${workerName}.${subdomain}.workers.dev`;
}
