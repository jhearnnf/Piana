import { describe, expect, it } from "vitest";
import type { Note } from "../src/core/types.ts";
import type { PressEntry, Take } from "../src/game/pressLog.ts";
import { addTake, markTake, parseTakes, troubleLevels, type TroubleMap } from "../src/game/trouble.ts";

const note = (midi: number, time: number, hand: Note["hand"] = "right"): Note => ({
  midi, time, duration: 0.3, velocity: 0.8, hand,
});
const take = (presses: PressEntry[], extra: Partial<Take> = {}): Take => ({
  v: 1, at: 0, song: "s", difficulty: "hard", hand: "both", wait: false, speed: 1,
  from: 0, to: 4, complete: true, seconds: 4, presses, ...extra,
});

const other: PressEntry = ["perfect", 900, 72, 0.9, 0];
const clean = take([other, ["perfect", 1000, 60, 1, 0]]);
const miss = take([other, ["missed", 1150, 60, 1]]);

function levelAfter(...takes: Take[]): number {
  const trouble: TroubleMap = new Map();
  for (const t of takes) addTake(trouble, t);
  return troubleLevels(trouble, [note(60, 1)], "both")[0]!;
}

describe("how much trouble a note is", () => {
  it("shows nothing for a note never played, or played cleanly", () => {
    expect(levelAfter()).toBe(0);
    expect(levelAfter(clean, clean)).toBe(0);
  });

  it("shows a note missed every time more strongly than one missed once", () => {
    const once = levelAfter(miss);
    expect(once).toBeGreaterThan(0);
    expect(levelAfter(miss, miss, miss)).toBeGreaterThan(once);
  });

  it("forgets a single slip after one clean lap", () => {
    expect(levelAfter(miss, clean)).toBe(0);
  });

  it("fades a stubborn note lap by lap until it is gone", () => {
    const stubborn = [miss, miss, miss, miss, miss];
    const levels = [0, 1, 2, 3].map((n) => levelAfter(...stubborn, ...Array(n).fill(clean)));
    expect(levels[1]).toBeLessThan(levels[0]!);
    expect(levels[2]).toBeLessThan(levels[1]!);
    expect(levels[3]).toBe(0);
  });

  it("counts recent laps for more than old ones", () => {
    expect(levelAfter(clean, clean, miss, miss)).toBeGreaterThan(levelAfter(miss, miss, clean, clean));
  });

  it("leaves the hand the app is playing alone", () => {
    const trouble: TroubleMap = new Map();
    addTake(trouble, miss);
    expect(troubleLevels(trouble, [note(60, 1, "left")], "right")).toEqual([0]);
  });

  it("shows both copies of a doubled note", () => {
    const trouble: TroubleMap = new Map();
    addTake(trouble, miss);
    const [a, b] = troubleLevels(trouble, [note(60, 1), note(60, 1.01)], "both");
    expect(a).toBeGreaterThan(0);
    expect(b).toBe(a);
  });
});

describe("marking a take", () => {
  it("blames a wrong key on the note it was a try at, even once corrected", () => {
    const marks = markTake(take([
      ["wrong", 900, 61, 0.9, 60, 1],
      ["perfect", 1000, 60, 1, 0],
    ]));
    expect(marks.get("60@1000")).toBeGreaterThan(0.5);
  });

  it("does not blame a note for a key nowhere near it", () => {
    const marks = markTake(take([["wrong", 900, 30, 0.9, 60, 1], ["wrong", 900, 30, 0.9, null, null]]));
    expect(marks.size).toBe(0);
  });

  it("ignores notes that went by while nobody was playing", () => {
    const marks = markTake(take([other, ["missed", 1150, 60, 1], ["missed", 9000, 62, 9]]));
    expect(marks.has("60@1000")).toBe(true);
    expect(marks.has("62@9000")).toBe(false);
  });

  it("marks a late press more than a prompt one, early or late alike", () => {
    const at = (late: number) => markTake(take([["good", 1000, 60, 1, late]])).get("60@1000")!;
    expect(at(30)).toBe(0);
    expect(at(140)).toBeGreaterThan(at(90));
    expect(at(-140)).toBe(at(140));
  });

  it("marks hunting for a key in wait mode, but not getting ready to start", () => {
    const marks = markTake(take(
      [["perfect", 5000, 60, 1, 5000], ["perfect", 5400, 62, 1.5, 100], ["perfect", 8000, 64, 2, 2400]],
      { wait: true },
    ));
    expect(marks.get("60@1000")).toBe(0);
    expect(marks.get("62@1500")).toBe(0);
    expect(marks.get("64@2000")).toBeGreaterThan(0.5);
  });
});

describe("reading takes back", () => {
  it("keeps the whole takes and skips torn lines, junk and other songs", () => {
    const good = JSON.stringify(miss);
    const raw = [
      good.slice(40), good, "", "null", "{}",
      JSON.stringify({ ...miss, song: "other" }),
      JSON.stringify({ ...miss, presses: [["perfect", 1, 60]] }),
      good, good.slice(0, 50),
    ].join("\n");
    expect(parseTakes(raw, "s")).toEqual([miss, miss]);
    expect(parseTakes(null, "s")).toEqual([]);
  });
});
