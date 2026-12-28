import { useRef, useState } from 'react';
import {
  importCustomers,
  type ImportReport,
  type ImportServices,
} from '../modules/contacts/import-customers.ts';
import type { CombinedCustomer } from '../modules/suppression/same-address.ts';

export interface Import {
  start: (customers: CombinedCustomer[], unsubscribed: ReadonlySet<string>) => Promise<void>;
  busy: boolean;
  /** How far the current import is, or the result of the last one. */
  report: ImportReport | undefined;
  forgetReport: () => void;
}

/** The browser then asks whether the owner really wants to close or reload the page. */
const askBeforeClosing = (event: BeforeUnloadEvent) => event.preventDefault();

/** Saves a checked file. Presses while it runs do nothing. */
export function useImport(services: ImportServices): Import {
  // State changes only at the next render, which is too late for a quick second press.
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<ImportReport>();

  const start: Import['start'] = async (customers, unsubscribed) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    // Not in an effect, because the import also continues when the owner opens another screen.
    window.addEventListener('beforeunload', askBeforeClosing);
    try {
      setReport(await importCustomers(services, customers, unsubscribed, setReport));
    } finally {
      window.removeEventListener('beforeunload', askBeforeClosing);
      running.current = false;
      setBusy(false);
    }
  };
  return { start, busy, report, forgetReport: () => setReport(undefined) };
}
