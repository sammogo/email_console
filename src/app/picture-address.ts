import type { EmailMessage } from '../modules/sending/email-sender.ts';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import { toBase64 } from '../shared/base64.ts';

/** An address that holds the picture itself, so that nothing is loaded from the internet. */
export function pictureAddress({ data, type }: Pick<TemplatePicture, 'data' | 'type'>): string {
  return `data:${type};base64,${toBase64(data)}`;
}

/**
 * Returns the HTML of an email for a screen, where `cid:` links do not work. Never send it, because
 * many email programs do not show such pictures. buildEmail() makes typed text safe, so only its own
 * pictures match.
 */
export const withLocalPictures = ({
  html,
  pictures = [],
}: Pick<EmailMessage, 'html' | 'pictures'>): string =>
  pictures.reduce(
    (shown, picture) =>
      shown.replace(`<img src="cid:${picture.name}"`, `<img src="${pictureAddress(picture)}"`),
    html,
  );
