/**
 * Where each fox of the herd circles: rings round the middle of the floor, filled from the inside out
 *
 * Fox `i` takes the next seat on the innermost ring with room, so the herd grows outwards as the pane adds foxes and
 * shrinks back inwards. Every fox on a ring plays the same clip in `mixed`, so foxes that share a ring share a pace and
 * never run through each other.
 */

/** The innermost ring's radius, in fox heights: room in the middle for the camera's target */
const FIRST_RING = 4;
/** Between rings: a fox is about a quarter of a height wide, so neighbours on two rings pass clear */
const RING_GAP = 1.2;
/** Between foxes along a ring, nose to nose: a fox is about two heights long */
const SPACING = 2.6;
/** The most foxes the pane offers, and the crowd's slots */
export const MAX_FOXES = 5000;

/** A fox's ring, its place on it at the start, and the ring's index from the middle */
export interface HerdSeat {
  radius: number;
  angle: number;
  ring: number;
}

const seats: HerdSeat[] = [];

for (let ring = 0; seats.length < MAX_FOXES; ring++) {
  const radius = FIRST_RING + ring * RING_GAP;
  const count = Math.floor((2 * Math.PI * radius) / SPACING);
  // Each ring starts a little round from the last, so the herd doesn't line up in spokes.
  const twist = ring * 0.7;

  for (let k = 0; k < count && seats.length < MAX_FOXES; k++) {
    seats.push({ radius, angle: twist + (k / count) * Math.PI * 2, ring });
  }
}

/** Fox `index`'s seat */
export function getHerdSeat(index: number): HerdSeat {
  return seats[index];
}
