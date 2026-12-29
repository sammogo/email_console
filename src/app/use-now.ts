import { useEffect, useState } from 'react';
import type { Clock } from '../shared/clock.ts';

const SECOND = 1000;
const LOOK_EVERY = 30 * SECOND;
/** Browsers look only once a minute in a hidden tab, so a longer gap means that the device slept. */
const SLEPT_AFTER = 5 * 60 * SECOND;
/** By then, a device that woke up has its connection back, or knows that it is lost. */
const AWAKE_AFTER = 20 * SECOND;

export interface Now {
  now: Date;
  /**
   * True shortly after the device slept. What was read before is then old, although the connection
   * still seems to be there.
   */
  isWakingUp: boolean;
}

/** Follows the clock, so that texts about time become right while a page stays open. */
export function useNow(clock: Clock): Now {
  const [state, setState] = useState<Now>(() => ({ now: clock.now(), isWakingUp: false }));
  useEffect(() => {
    let last = clock.now().getTime();
    let wokeAt = -Infinity;
    const look = () => {
      const now = clock.now();
      const time = now.getTime();
      if (time - last > SLEPT_AFTER) wokeAt = time;
      last = time;
      setState({ now, isWakingUp: time - wokeAt < AWAKE_AFTER });
    };
    const timer = setInterval(look, LOOK_EVERY);
    // Timers stand still while a phone sleeps.
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [clock]);
  return state;
}
