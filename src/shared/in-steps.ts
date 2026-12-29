/** Splits a list into parts of at most `size`, in the same order. An empty list has no parts. */
export function inSteps<T>(all: T[], size: number): T[][] {
  const steps: T[][] = [];
  for (let start = 0; start < all.length; start += size) steps.push(all.slice(start, start + size));
  return steps;
}
