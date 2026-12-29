import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { codeFromLink, TEST_CODE } from '../modules/suppression/link-code.ts';
import {
  unsubscribeByLink,
  type LinkRequests,
  type LinkResult,
} from '../modules/suppression/link-requests.ts';

type State = 'loading' | 'ready' | 'saving' | 'already' | LinkResult;

/** Milliseconds to wait for the database. On a bad connection an answer can take minutes. */
const SHOW_BUTTON_AFTER = 4_000;
const GIVE_UP_AFTER = 15_000;

const WRONG_LINK = 'This link does not work. To unsubscribe, reply to the email instead.';
const MESSAGES: Record<State, string> = {
  loading: 'Loading…',
  ready: 'Press the button to stop all announcements by email.',
  saving: 'Please wait…',
  unsubscribed: 'You are unsubscribed. You will get no more announcements.',
  already: 'You are already unsubscribed. You do not need to do anything.',
  'wrong-link': WRONG_LINK,
  failed:
    'That did not work. Check your internet connection and try again. If it still does not work, reply to the email instead.',
};

/** The only page that customers see. It never shows who a link belongs to. */
export function UnsubscribePage({ requests }: { requests: LinkRequests }) {
  const code = codeFromLink(useSyncExternalStore(onLinkChange, currentLink));
  return (
    <main>
      <h1>Unsubscribe</h1>
      {code === undefined && <p role="status">{WRONG_LINK}</p>}
      {code === TEST_CODE && <p role="status">This is a test link. Nobody was unsubscribed.</p>}
      {/* The key starts again for another link, so that an answer never seems to belong to it. */}
      {code !== undefined && code !== TEST_CODE && (
        <Request key={code} code={code} requests={requests} />
      )}
    </main>
  );
}

function Request({ code, requests }: { code: string; requests: LinkRequests }) {
  const [state, setState] = useState<State>('loading');
  /** The press that she waits for. It changes at once, while the state changes at the next render. */
  const running = useRef<object>(undefined);

  useEffect(() => {
    // A late answer must not replace a running press or its result.
    const show = (next: State) =>
      setState((now) => (now === 'loading' || now === 'ready' ? next : now));
    // Without an answer she can still try. Pressing the button tells her what is wrong.
    const timer = setTimeout(show, SHOW_BUTTON_AFTER, 'ready');
    requests
      .exists(code)
      .then(
        (exists) => show(exists ? 'already' : 'ready'),
        () => show('ready'),
      )
      .finally(() => clearTimeout(timer));
    return () => clearTimeout(timer);
  }, [code, requests]);

  const press = async () => {
    if (running.current) return;
    const thisPress = {};
    running.current = thisPress;
    setState('saving');
    const fail = () => {
      // An earlier press that already took too long must not stop a newer one.
      if (running.current !== thisPress) return;
      running.current = undefined;
      // The late answer of an earlier press can already have shown that she is unsubscribed.
      setState((now) => (now === 'saving' ? 'failed' : now));
    };
    const timer = setTimeout(fail, GIVE_UP_AFTER);
    const result = await unsubscribeByLink(requests, code);
    clearTimeout(timer);
    // The other results are certain, so they count even when they come late.
    if (result === 'failed') fail();
    else setState(result);
  };

  const showsButton = state === 'ready' || state === 'saving' || state === 'failed';
  return (
    <>
      {/* The same element shows every message, so that a screen reader reads each change. */}
      <p role="status">{MESSAGES[state]}</p>
      {showsButton && (
        <>
          <p id="permanent">This cannot be undone.</p>
          {/* "disabled" would take the keyboard focus away. */}
          <button
            type="button"
            aria-describedby="permanent"
            aria-disabled={state === 'saving'}
            onClick={() => void press()}
          >
            {state === 'failed' ? 'Try again' : 'Unsubscribe'}
          </button>
        </>
      )}
    </>
  );
}

const currentLink = () => window.location.hash;

function onLinkChange(changed: () => void) {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
}
