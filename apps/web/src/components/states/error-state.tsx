import { ApiError, errorCase } from '@/api';
import { Button } from '@/components/ui/button';
import { StateScreen } from './state-screen';

type ErrorStateProps = {
  /** What could not be shown, read by a screen reader with the code: "The pool list could not be loaded". */
  title: string;
  /** What was thrown. Its case decides the code, the words and the step; its own message is never shown. */
  error: unknown;
  onRetry: () => void;
};

/**
 * A part of a page that failed, in the same form as a page that failed: its standard code, what that means for the
 * user, and the one step that helps. What failed is the accessible name of the code. The step is "Try again" when asking again can succeed, "Reload" when the page itself is out of date, and no button when
 * neither would change the answer.
 */
export function ErrorState({ title, error, onRetry }: ErrorStateProps) {
  const found = errorCase(error);
  const wait = error instanceof ApiError ? error.retryAfterSeconds : undefined;
  return (
    <StateScreen
      alert
      code={found.display}
      title={title}
      actions={
        found.step === 'retry' ? (
          <Button variant="quiet" size="lg" onClick={onRetry}>
            Try again
          </Button>
        ) : found.step === 'reload' ? (
          <Button variant="quiet" size="lg" onClick={() => window.location.reload()}>
            Reload
          </Button>
        ) : undefined
      }
    >
      {/* When the API said how long to wait, the sentence says that instead of "a moment". */}
      {wait ? found.message.replace('a moment', `${wait} seconds`) : found.message}
    </StateScreen>
  );
}
