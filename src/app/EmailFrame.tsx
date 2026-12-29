import { useLayoutEffect, useRef } from 'react';

interface Props {
  html: string;
  /** In pixels. */
  width: number;
}

/** Makes the area around the frame as high as the email, so that only the screen scrolls down. */
function fitHeight(frame: HTMLIFrameElement) {
  const email = frame.contentDocument!.documentElement;
  frame.parentElement!.style.height = `${Math.ceil(email.getBoundingClientRect().height)}px`;
}

/**
 * Shows an email apart from the panel. The frame cannot run scripts, send forms, or open windows.
 * "allow-same-origin" only lets the panel measure the email. Never add "allow-scripts" to it,
 * because the email could then reach the panel.
 */
export function EmailFrame({ html, width }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => fitHeight(frame.current!), [width]);
  return (
    <div className="scroll email" role="region" aria-label="Email" tabIndex={0}>
      <div style={{ width }}>
        <iframe
          // Another email in the same frame would add a step to the Back button.
          key={html}
          ref={frame}
          title="Email preview"
          sandbox="allow-same-origin"
          srcDoc={html}
          onLoad={(event) => fitHeight(event.currentTarget)}
        />
      </div>
    </div>
  );
}
