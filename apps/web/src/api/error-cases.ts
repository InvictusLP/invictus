import { ApiError } from './errors';

// Every way a page or a request can fail, as one list (DESIGN.md 8, Error codes). A failure that came with an HTTP
// status is named by that status and its standard reason phrase (RFC 9110). A failure that has no status, because no
// answer came back or because it happened in the browser, has a code of our own that starts with `ERR_`, and is
// drawn as the status that means the same to a user, so every state screen shows a three-digit code. Each case
// has the words a user reads and the one step that helps, so the same failure reads the same on every screen.

type Step =
  /** Asking again can succeed. */
  | 'retry'
  /** The page itself is out of date: only a reload helps. */
  | 'reload'
  /** Nothing the user does here changes the answer. */
  | 'none';

export type ErrorCase = {
  /** The code as it is quoted: `429`, `ERR_NETWORK`. */
  code: string;
  /** The code as the large figures of a state screen: always a three-digit status. */
  display: string;
  /** The standard reason phrase of a status, or a few words for a code of our own. */
  reason: string;
  /** What happened, in a few words: what a state screen shows. */
  title: string;
  /** The same in full, with what to do: for a panel or a toast that has no button of its own. */
  message: string;
  step: Step;
  /** A failure, or a state that is nobody's fault. */
  tone: 'neg' | 'neutral';
};

const http = (
  status: number,
  reason: string,
  title: string,
  message: string,
  step: Step,
  tone: ErrorCase['tone'] = 'neg',
): ErrorCase => ({ code: String(status), display: String(status), reason, title, message, step, tone });

const SAFE = 'Your funds and positions are not affected.';

const HTTP_CASES: Record<number, ErrorCase> = {
  400: http(
    400,
    'Bad Request',
    'This request is not valid',
    'The link or a filter holds a value the terminal does not accept. Check it and try again.',
    'none',
  ),
  401: http(
    401,
    'Unauthorized',
    'Sign in to continue',
    'This part of the terminal needs an account.',
    'none',
    'neutral',
  ),
  403: http(403, 'Forbidden', 'You do not have access', 'Your account is not allowed to open this.', 'none', 'neutral'),
  404: http(
    404,
    'Not Found',
    'Page not found',
    'What you asked for does not exist, or no longer does. The link may be old or mistyped.',
    'none',
    'neutral',
  ),
  408: http(
    408,
    'Request Timeout',
    'The request took too long',
    'The connection was too slow to finish. Try again.',
    'retry',
  ),
  409: http(
    409,
    'Conflict',
    'This changed in the meantime',
    'Something was updated while you were here. Reload to see the latest.',
    'reload',
    'neutral',
  ),
  410: http(
    410,
    'Gone',
    'This is no longer here',
    'What you asked for was removed and will not come back.',
    'none',
    'neutral',
  ),
  422: http(
    422,
    'Unprocessable Content',
    'Some values are not valid',
    'One of the values sent cannot be used. Check it and try again.',
    'none',
  ),
  429: http(
    429,
    'Too Many Requests',
    'Too many requests',
    'You are going a little fast for us. Wait a moment, then try again.',
    'retry',
  ),
  500: http(500, 'Internal Server Error', 'Failed on our side', `${SAFE} Try again in a moment.`, 'retry'),
  501: http(
    501,
    'Not Implemented',
    'Not available yet',
    'This part of the terminal is not available yet.',
    'none',
    'neutral',
  ),
  502: http(502, 'Bad Gateway', 'A service failed', `${SAFE} Try again in a moment.`, 'retry'),
  503: http(
    503,
    'Service Unavailable',
    'Unavailable right now',
    `We are under maintenance or heavy load. ${SAFE}`,
    'retry',
  ),
  504: http(504, 'Gateway Timeout', 'A service took too long', `${SAFE} Try again in a moment.`, 'retry'),
};

/** No answer came back at all: the device is offline, or the terminal cannot be reached. */
const NETWORK: ErrorCase = {
  code: 'ERR_NETWORK',
  // The terminal cannot be reached: to a user that is what Service Unavailable says.
  display: '503',
  reason: 'No connection',
  title: 'No connection',
  message: 'Your device is offline, or the terminal cannot be reached. Check your connection and try again.',
  step: 'retry',
  tone: 'neg',
};

/** This tab runs an older version than the server: a page's code is gone, or an answer has a newer shape. */
const VERSION: ErrorCase = {
  code: 'ERR_VERSION',
  // The standard status for "this client must move to a newer version".
  display: '426',
  reason: 'New version',
  title: 'A new version is ready',
  message: 'The terminal was updated while this tab was open. Reload to continue with the latest version.',
  step: 'reload',
  tone: 'neutral',
};

/** Something failed in the page itself, in the browser. */
const APP: ErrorCase = {
  code: 'ERR_APP',
  // A failure inside the terminal, as the server's own failure is named.
  display: '500',
  reason: 'Page error',
  title: 'This page failed',
  message: `${SAFE} Try again, or reload the page.`,
  step: 'retry',
  tone: 'neg',
};

/** The case of a status. One that is not in the list reads as the plain failure of its class, under its own number. */
export const statusCase = (status: number): ErrorCase => {
  const known = HTTP_CASES[status];
  if (known) return known;
  const like = status >= 500 ? HTTP_CASES[500] : HTTP_CASES[400];
  return like
    ? {
        ...like,
        code: String(status),
        display: String(status),
        reason: status >= 500 ? 'Server Error' : 'Client Error',
      }
    : APP;
};

/** A page whose code could not be fetched. */
const isStaleBuild = (error: Error) =>
  error.name === 'ChunkLoadError' || /loading chunk|failed to load chunk/i.test(error.message);

/**
 * The case of anything that was thrown. An error's own message is never used: it can hold an address or a detail of
 * the server. A failure the server reported while it drew a page arrives with a `digest`, and is a 500.
 */
export const errorCase = (error: unknown): ErrorCase => {
  if (error instanceof ApiError) {
    if (error.kind === 'network') return NETWORK;
    if (error.kind === 'invalid-answer') return VERSION;
    if (error.status !== null) return statusCase(error.status);
    return error.kind === 'rate-limited' ? statusCase(429) : statusCase(500);
  }
  if (error instanceof Error) {
    if (isStaleBuild(error)) return VERSION;
    if ('digest' in error && typeof error.digest === 'string') return statusCase(500);
  }
  return APP;
};
