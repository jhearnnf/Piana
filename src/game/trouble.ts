import type { HandSelection, Note } from "../core/types.ts";
import { isPracticed } from "./practice.ts";
import type { PressEntry, Take } from "./pressLog.ts";

/**
 * Which notes keep going wrong, worked out from the record of every press.
 *
 * Each take gives each note it touched one mark, from 0 (played cleanly) to 1 (missed), and
 * a note's trouble is the average of its marks with the latest counting most. So a slip made
 * once is forgotten after a clean lap, a note fluffed every time stands out, and a note you
 * have learnt lets go of its history within a few laps instead of dragging it about.
 *
 * Pure: it is handed text and takes, and knows nothing of files or canvases.
 */

/** What is known about one note: its marks so far, and how much evidence they amount to. */
interface Standing {
  marks: number;
  weight: number;
}

/** Every note with any history, by {@link noteKey}. */
export type TroubleMap = Map<string, Standing>;

/** How much a take still counts for once the note has been played in another. */
const FADE = 0.6;

/**
 * Clean takes every note is assumed to have behind it. What stops one miss, on a note never
 * played before, from looking as bad as a note missed every time.
 */
const BENEFIT_OF_DOUBT = 1.5;

/** Trouble below the first is not shown at all; at the second it is shown at full strength. */
const SHOW_FROM = 0.2;
const SHOW_FULL = 0.6;

/** The mark for a wrong key, by whether it was the wrong key or the right one mistimed. */
const WRONG_KEY = 0.8;
const WRONG_TIME = 0.5;

/** A wrong key further than this from the note, in semitones, was not a try at it. */
const TRY_SEMITONES = 12;

/** The mark for the latest a press can be and still count, and where lateness starts. */
const LATE_MARK = 0.6;
const LATE_FROM_MS = 60;
const LATE_FULL_MS = 150;

/** The same in wait mode, where the music stands still for as long as you hunt for a key. */
const HUNT_MARK = 0.8;
const HUNT_FROM_MS = 500;
const HUNT_FULL_MS = 2500;

/** A miss with no key pressed this near it is someone listening, not someone missing. */
const PLAYING_MS = 4000;

/** Notes closer than this were struck together. */
const TOGETHER_SEC = 0.08;

/** Copies of a pitch closer than this were recorded as one key. See pressLog.ts. */
const SAME_PRESS_SEC = 0.03;

/** Notes are known by pitch and written start, which survive a change of difficulty or hand. */
function noteKey(midi: number, sec: number): string {
  return `${midi}@${Math.round(sec * 1000)}`;
}

/** The marks one take gives, by note. A note that went wrong several ways gets the worst. */
export function markTake(take: Pick<Take, "wait" | "speed" | "presses">): Map<string, number> {
  const marks = new Map<string, number>();
  const mark = (midi: number, sec: number, value: number): void => {
    const key = noteKey(midi, sec);
    marks.set(key, Math.max(marks.get(key) ?? 0, value));
  };

  const pressedAt = take.presses.filter((p) => p[0] !== "missed").map((p) => p[1]);
  // Wait mode's first chord includes the time it took to get your hands to the keys.
  const opening = take.presses.find((p) => p[0] === "perfect" || p[0] === "good")?.[3] ?? null;

  for (const entry of take.presses) {
    if (entry[0] === "missed") {
      const [, atMs, midi, sec] = entry;
      if (pressedAt.some((t) => Math.abs(t - atMs) <= PLAYING_MS)) mark(midi, sec, 1);
    } else if (entry[0] === "wrong") {
      const [, , midi, , meantMidi, meantSec] = entry;
      if (meantMidi === null || meantSec === null) continue;
      if (Math.abs(meantMidi - midi) > TRY_SEMITONES) continue;
      mark(meantMidi, meantSec, meantMidi === midi ? WRONG_TIME : WRONG_KEY);
    } else {
      const [, , midi, sec, lateMs] = entry;
      const settling = take.wait && opening !== null && Math.abs(sec - opening) <= TOGETHER_SEC;
      mark(midi, sec, settling ? 0 : lateness(lateMs, take));
    }
  }
  return marks;
}

function lateness(lateMs: number, take: Pick<Take, "wait" | "speed">): number {
  if (take.wait) return HUNT_MARK * between(lateMs, HUNT_FROM_MS, HUNT_FULL_MS);
  // Back into song time, which is what the window a press has to land in is measured in.
  return LATE_MARK * between(Math.abs(lateMs) * take.speed, LATE_FROM_MS, LATE_FULL_MS);
}

/** Where `value` lies from `low` to `high`, as 0..1. */
function between(value: number, low: number, high: number): number {
  return Math.min(1, Math.max(0, (value - low) / (high - low)));
}

/** Take account of one more take, the latest so far. Notes it never reached are untouched. */
export function addTake(
  trouble: TroubleMap,
  take: Pick<Take, "wait" | "speed" | "presses">,
): void {
  for (const [key, value] of markTake(take)) {
    const before = trouble.get(key) ?? { marks: 0, weight: 0 };
    trouble.set(key, { marks: before.marks * FADE + value, weight: before.weight * FADE + 1 });
  }
}

/**
 * How strongly to show each note of `notes` as trouble, 0..1, in the same order.
 *
 * Only for the hand being practised: the other is the app's to play, however badly you
 * played it yesterday.
 */
export function troubleLevels(
  trouble: ReadonlyMap<string, Standing>,
  notes: readonly Note[],
  hand: HandSelection,
): number[] {
  const lastOf = new Map<number, { time: number; level: number }>();
  const levels = new Array<number>(notes.length).fill(0);
  const inOrder = notes.map((note, i) => ({ note, i })).sort((a, b) => a.note.time - b.note.time);
  for (const { note, i } of inOrder) {
    if (!isPracticed(note, hand)) continue;
    const last = lastOf.get(note.midi);
    // The second copy of a doubled note has no record of its own, and is drawn on top.
    if (last && note.time - last.time <= SAME_PRESS_SEC) {
      levels[i] = last.level;
      continue;
    }
    const standing = trouble.get(noteKey(note.midi, note.time));
    const average = standing ? standing.marks / (standing.weight + BENEFIT_OF_DOUBT) : 0;
    const level = between(average, SHOW_FROM, SHOW_FULL);
    levels[i] = level;
    lastOf.set(note.midi, { time: note.time, level });
  }
  return levels;
}

/**
 * Read a song's press file back, oldest take first.
 *
 * Line by line, and a line that is not a whole take is skipped: a crash can leave the last
 * one torn, and only the end of a long file is read, so the first may be half a line.
 */
export function parseTakes(raw: string | null, song: string): Take[] {
  const takes: Take[] = [];
  for (const line of (raw ?? "").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const take: unknown = JSON.parse(line);
      if (isTake(take) && take.song === song) takes.push(take);
    } catch {
      /* torn or junk: one take lost, not the file */
    }
  }
  return takes;
}

function isTake(value: unknown): value is Take {
  if (typeof value !== "object" || value === null) return false;
  const take = value as Record<string, unknown>;
  return (
    take.v === 1 &&
    typeof take.song === "string" &&
    typeof take.wait === "boolean" &&
    isNumber(take.speed) &&
    Array.isArray(take.presses) &&
    take.presses.every(isEntry)
  );
}

function isEntry(value: unknown): value is PressEntry {
  if (!Array.isArray(value)) return false;
  const [kind, ...rest] = value as unknown[];
  if (kind === "perfect" || kind === "good") return rest.length === 4 && rest.every(isNumber);
  if (kind === "missed") return rest.length === 3 && rest.every(isNumber);
  if (kind !== "wrong" || rest.length !== 5 || !rest.slice(0, 3).every(isNumber)) return false;
  return rest.slice(3).every((v) => v === null || isNumber(v));
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
