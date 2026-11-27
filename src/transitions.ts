export type Direction = 'enter' | 'exit';

export const TRANSITION_SECONDS = { enter: 5, exit: 0.42 } as const;

function smooth(start: number, end: number, elapsed: number) {
  const t = Math.min(1, Math.max(0, (elapsed - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

export function sampleTransition(direction: Direction, seconds: number) {
  if (direction === 'enter') {
    const intensity = smooth(0, 0.075, seconds);
    return {
      intensity,
      extraLift: 0.075 * (1 - smooth(0.08, 0.5, seconds)),
      color: smooth(3.5, TRANSITION_SECONDS.enter, seconds),
    };
  }
  return {
    intensity: 1 - smooth(0.06, TRANSITION_SECONDS.exit, seconds),
    extraLift: 0.035 * smooth(0.025, 0.12, seconds) * (1 - smooth(0.12, 0.42, seconds)),
    color: 1 - smooth(0, 0.045, seconds),
  };
}
