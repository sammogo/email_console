/** Pausing, resuming and cancelling a campaign. The rules of the database allow the same changes. */
import type { Campaign, ConfirmedCampaign, StatusStore } from './campaigns.ts';

type Status = ConfirmedCampaign['status'];
export type Control = 'pause' | 'resume' | 'cancel';

const CHANGES: Record<Control, { from: Status[]; to: Status }> = {
  pause: { from: ['running'], to: 'paused' },
  resume: { from: ['paused'], to: 'running' },
  // Nothing leads back from here.
  cancel: { from: ['running', 'paused'], to: 'cancelled' },
};

export const mayControl = (status: Status, control: Control): boolean =>
  CHANGES[control].from.includes(status);

export type ControlResult =
  | { status: 'done' }
  /** Nothing was changed. `now` is its status, or missing when there is no such campaign. */
  | { status: 'refused'; now: Campaign['status'] | undefined };

/**
 * Another device or the cloud job can change the campaign at the same moment. Whatever comes first,
 * only the changes above happen. It is also done when the campaign already is as she wants it.
 */
export async function controlCampaign(
  store: Pick<StatusStore, 'changeStatus'>,
  id: string,
  control: Control,
): Promise<ControlResult> {
  const { from, to } = CHANGES[control];
  const now = await store.changeStatus(id, from, to);
  return now === to ? { status: 'done' } : { status: 'refused', now };
}
