import { useCallback } from 'react';
import { checkErasureDelay, type ErasureServices } from '../modules/sending/erasure-delay.ts';
import { useTask } from './use-task.ts';

const REASONS = {
  'not-connected': 'no Gmail account is connected',
  'not-responding': 'no connected Gmail account is responding',
};

/**
 * Says when a deleted customer stays in the campaigns for now. Without an answer it says nothing,
 * because the page around it already reports a lost connection.
 */
export function ErasureNotice({ services }: { services: ErasureServices }) {
  const { customers, senders, clock } = services;
  const { outcome } = useTask(
    useCallback(
      () => checkErasureDelay({ customers, senders, clock }),
      [customers, senders, clock],
    ),
  );
  if (outcome.status !== 'done' || !outcome.value) return null;
  return (
    <p role="status" className="warning">
      The name and address of a customer you deleted may still be in past campaigns, because{' '}
      {REASONS[outcome.value]}. They are removed by themselves as soon as an account responds.{' '}
      <a href="#/settings">Sending account in Settings</a>
    </p>
  );
}
