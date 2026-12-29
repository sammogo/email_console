/** The addresses for making a template from a campaign. They hold its ID, so that reloading works. */
import { STARTER_TEMPLATES } from '../modules/templates/starter-templates.ts';
import { EMPTY_TEMPLATE, type TemplateContent } from '../modules/templates/templates.ts';

export const campaignAddress = (campaignId: string): string => `#/campaigns/${campaignId}`;
/** Here she chooses how to start. */
export const newTemplateAddress = (campaignId: string): string =>
  `${campaignAddress(campaignId)}/new-template`;
export const emptyTemplateAddress = (campaignId: string): string =>
  `${newTemplateAddress(campaignId)}/empty`;

const NEW_TEMPLATE = /^#\/campaigns\/([0-9a-f]{32})\/new-template(?:\/(.*))?$/;

export interface CampaignTemplate {
  campaignId: string;
  /** What the editor starts with. Without it, she still has to choose. */
  start?: TemplateContent;
}

/** Returns nothing when the address is not one of these. */
export function campaignTemplateAt(address: string): CampaignTemplate | undefined {
  const [, campaignId, startId] = NEW_TEMPLATE.exec(address) ?? [];
  if (!campaignId) return undefined;
  if (startId === undefined) return { campaignId };
  if (startId === 'empty') return { campaignId, start: EMPTY_TEMPLATE };
  const example = STARTER_TEMPLATES.find(({ id }) => id === startId);
  return example && { campaignId, start: example.content };
}
