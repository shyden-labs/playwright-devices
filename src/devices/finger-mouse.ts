/**
 * `page.mouse`'s `move`, `down` and `up` as one real finger drag on a phone (shyden-labs/playwright-devices#116).
 * A phone makes a whole drag at once and straight, so nothing is touched until `up`, and what a finger cannot do
 * (hover, bend, press another button) fails by name.
 */
/** `mouse.down` and `mouse.up`'s options; a finger has no button but the one, and presses once. */
interface ButtonOptions {
  button?: 'left' | 'right' | 'middle';
  clickCount?: number;
}

export interface FingerMouse {
  move(x: number, y: number): Promise<void>;
  down(options?: ButtonOptions): Promise<void>;
  up(options?: ButtonOptions): Promise<void>;
  /** One tap, which leaves the mouse at that point. */
  click(x: number, y: number): Promise<void>;
}

/** A point of what shows, in page pixels. */
export interface PagePoint {
  x: number;
  y: number;
}

/** How far, in page pixels, a point may lie off the line and still be a straight drag: rounding, not a bend. */
const OFF_LINE = 1;

const named = ({ x, y }: PagePoint): string => `(${x}, ${y})`;

const distance = (from: PagePoint, to: PagePoint): number => Math.hypot(to.x - from.x, to.y - from.y);

/** The first point of `path` that a straight drag from its start to its end does not pass in turn. */
function offTheLine(path: PagePoint[], start: PagePoint, end: PagePoint): PagePoint | undefined {
  const length = distance(start, end);
  let reached = 0;
  return path.find((point) => {
    if (length === 0) return distance(start, point) > OFF_LINE;
    const [dx, dy] = [(end.x - start.x) / length, (end.y - start.y) / length];
    const [px, py] = [point.x - start.x, point.y - start.y];
    const along = px * dx + py * dy;
    const aside = Math.abs(px * dy - py * dx);
    const passed = aside <= OFF_LINE && along >= reached - OFF_LINE && along <= length + OFF_LINE;
    reached = Math.max(reached, along);
    return !passed;
  });
}

function refuseButtons(method: string, options: ButtonOptions): void {
  const { button = 'left', clickCount = 1 } = options;
  if (button !== 'left' || clickCount !== 1)
    throw new Error(`not routed to real input yet: mouse.${method} with ${JSON.stringify(options)}`);
}

/** `act` done now, answered as Playwright's mouse answers: a promise, which a refusal rejects. */
const settled = (act: () => void): Promise<void> =>
  new Promise((resolve) => {
    act();
    resolve();
  });

/** `tap` and `drag` touch the phone, at points of what shows. */
export function fingerMouse(
  tap: (point: PagePoint) => Promise<void>,
  drag: (from: PagePoint, to: PagePoint) => Promise<void>,
): FingerMouse {
  /** Where the mouse is, once a move has said. */
  let at: PagePoint | undefined;
  /** Whether a move since the last `up` or click has already said where the finger goes down. */
  let aimed = false;
  /** Every point since `down`, while the finger is down. */
  let path: PagePoint[] | undefined;

  function move(x: number, y: number): void {
    if (path === undefined && aimed && at !== undefined) {
      throw new Error(`a finger cannot hover: mouse.move${named({ x, y })} after mouse.move${named(at)} with no mouse.down between them`);
    }
    at = { x, y };
    aimed = true;
    path?.push(at);
  }

  function down(options: ButtonOptions = {}): void {
    refuseButtons('down', options);
    if (path !== undefined) throw new Error('mouse.down while the finger is already down');
    if (at === undefined) throw new Error('mouse.down with no mouse.move before it: a finger needs a point to touch');
    path = [at];
  }

  async function up(options: ButtonOptions = {}): Promise<void> {
    refuseButtons('up', options);
    const [start, end] = [path?.[0], path?.at(-1)];
    if (path === undefined || start === undefined || end === undefined) throw new Error('mouse.up with no mouse.down before it');
    const bend = offTheLine(path, start, end);
    path = undefined;
    aimed = false;
    if (bend !== undefined) {
      throw new Error(
        `not routed to real input yet: a drag from ${named(start)} to ${named(end)} through ${named(bend)}, as one finger drag goes straight`,
      );
    }
    await (distance(start, end) === 0 ? tap(start) : drag(start, end));
  }

  async function click(x: number, y: number): Promise<void> {
    if (path !== undefined) throw new Error('mouse.click while the finger is already down');
    at = { x, y };
    aimed = false;
    await tap(at);
  }

  return {
    move: (x, y) =>
      settled(() => {
        move(x, y);
      }),
    down: (options) =>
      settled(() => {
        down(options);
      }),
    up,
    click,
  };
}
