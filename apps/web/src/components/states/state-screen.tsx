import type { ReactNode } from 'react';

type StateScreenProps = {
  /** The code, drawn large in white dots: `404`, `429`, `500`, `501`. Every state screen has one. */
  code: string;
  /** What failed or is missing. It is not shown: it is the accessible name of the code, with the code. */
  title: string;
  /** What happened, in a few words; the actions say what the user can do. */
  children: ReactNode;
  /** The next steps, the most useful first. */
  actions?: ReactNode;
  /** Announced to a screen reader at once: for a failure, not for an unfinished screen. */
  alert?: boolean;
};

/**
 * What a page, or a part of one, shows instead of its content (DESIGN.md 8, State screens): that the address leads
 * nowhere, that something failed, that a screen is not there yet. One layout for all of them, in the middle of the
 * space it is given: the dot-matrix code, the description and the buttons, and nothing else. The code is always in
 * white dots; a failure is not drawn in red, since the code and its words already say what happened.
 */
export function StateScreen({ code, title, children, actions, alert = false }: StateScreenProps) {
  return (
    <div
      role={alert ? 'alert' : undefined}
      className="content-enter flex flex-1 flex-col items-center justify-center gap-6 px-5 py-16 text-center"
    >
      <div className="flex flex-col items-center gap-3">
        <span
          role="img"
          aria-label={`${code}: ${title}`}
          className="num dot-matrix -mb-3 select-none font-bold text-display tracking-tight"
        >
          {code}
        </span>
        <p className="max-w-sm text-fg-soft">{children}</p>
      </div>
      {actions ? <div className="flex flex-wrap items-center justify-center gap-2">{actions}</div> : null}
    </div>
  );
}
