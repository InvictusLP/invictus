// Cloudflare Turnstile, the challenge the sign-in form answers (`POST /v1/session` takes its token). It is a vendor
// widget for sign-in, loaded from the one origin the CSP names, never a data call: the token goes to INVICTUS's API
// only. The script must come from this exact address (Cloudflare's client-side rendering guide).

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const TIMEOUT_MS = 60_000;

type Widget = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      appearance: 'interaction-only';
      callback: (token: string) => void;
      'error-callback': (code: string) => void;
      'expired-callback': () => void;
    },
  ) => string;
  remove: (id: string) => void;
};

let loading: Promise<Widget> | undefined;

const load = (): Promise<Widget> => {
  loading ??= new Promise<Widget>((resolve, reject) => {
    const fail = () => {
      loading = undefined;
      reject(new Error('The sign-in challenge could not be loaded.'));
    };
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => {
      const widget = (window as unknown as { turnstile?: Widget }).turnstile;
      if (widget) resolve(widget);
      else fail();
    };
    script.onerror = fail;
    document.head.append(script);
  });
  return loading;
};

/**
 * A fresh token of the challenge, single-use: the widget shows itself only when Cloudflare needs the visitor
 * (`interaction-only`) and is removed once it answers. Rejects on an error, on expiry and after a minute.
 */
export async function turnstileToken(siteKey: string): Promise<string> {
  const widget = await load();
  const container = document.createElement('div');
  container.dataset.turnstile = '';
  container.style.cssText = 'position:fixed;inset:auto 16px 16px auto;z-index:2147483000';
  document.body.append(container);
  let id: string | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The sign-in challenge timed out.')), TIMEOUT_MS);
      const settle =
        <T>(action: (value: T) => void) =>
        (value: T) => {
          clearTimeout(timer);
          action(value);
        };
      id = widget.render(container, {
        sitekey: siteKey,
        appearance: 'interaction-only',
        callback: (token) => settle(() => resolve(token)),
        'error-callback': () => settle(() => reject(new Error('The sign-in challenge failed.'))),
        'expired-callback': () => settle(() => reject(new Error('The sign-in challenge expired.'))),
      });
    });
  } finally {
    if (id !== undefined) widget.remove(id);
    container.remove();
  }
}
