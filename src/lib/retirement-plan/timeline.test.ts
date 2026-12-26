import { describe, expect, it } from "vitest";
import { input, person } from "./fixtures";
import { buildLanes } from "./timeline";
import type { Segment } from "./timeline";

const spans = (segments: Segment[]) => segments.map(({ kind, from, to }) => [kind, from, to]);
// born 1967, retires at 62 in 2029, Medicare in 2032
const long = { planToAge: 90 };

describe("buildLanes", () => {
  it("shows a gap between early retirement and Medicare", () => {
    const [lane] = buildLanes(input({ ...long, people: [person({ ssMonthlyAtFra: 2_000 })] }), 0);
    expect(lane).toMatchObject({ personId: "a", name: "Alex" });
    expect(spans(lane.cover)).toEqual([
      ["working", 2027, 2029],
      ["gap", 2029, 2032],
      ["medicare", 2032, 2057],
    ]);
    expect(spans(lane.income)).toEqual([["social-security", 2034, 2057]]);
  });

  it("leaves Social Security out for someone who never gets any", () => {
    const [lane] = buildLanes(input({ ...long, people: [person()] }), 0);
    expect(lane.income).toEqual([]);
    const cut = input({
      ...long,
      ssCutPercent: 100,
      ssCutStartYear: 2033,
      people: [person({ ssMonthlyAtFra: 2_000 })],
    });
    expect(buildLanes(cut, 0)[0].income).toEqual([]);
  });

  it("starts a spousal-only benefit once both have claimed", () => {
    const earner = person({ ssMonthlyAtFra: 2_000 }); // claims 2034
    const spouse = person({ id: "b", birthYear: 1969 }); // claims 2036
    const [, lane] = buildLanes(
      input({ ...long, filingStatus: "MARRIED_JOINT", people: [earner, spouse] }),
      0,
    );
    expect(spans(lane.income)).toEqual([["social-security", 2036, 2059]]);
  });

  it("shows cover from a working partner before the gap", () => {
    const partner = person({ id: "b", name: "Blair", birthYear: 1969, retireAge: 61 }); // 2030
    const [lane] = buildLanes(input({ ...long, people: [person(), partner] }), 0);
    expect(spans(lane.cover)).toEqual([
      ["working", 2027, 2029],
      ["covered", 2029, 2030],
      ["gap", 2030, 2032],
      ["medicare", 2032, 2059],
    ]);
  });

  it("shows a gap despite a working partner whose job covers no one else", () => {
    const partner = person({ id: "b", retireAge: 70 });
    const [lane] = buildLanes(
      input({ ...long, partnerCoverage: false, people: [person(), partner] }),
      0,
    );
    expect(spans(lane.cover)[1]).toEqual(["gap", 2029, 2032]);
  });

  it("has no gap for someone retiring at 67", () => {
    const [lane] = buildLanes(input({ ...long, people: [person({ retireAge: 67 })] }), 0);
    expect(spans(lane.cover)).toEqual([
      ["working", 2027, 2034],
      ["medicare", 2034, 2057],
    ]);
  });

  it("moves retirement with the shift", () => {
    const [lane] = buildLanes(input({ ...long, people: [person()] }), 1);
    expect(spans(lane.cover)[0]).toEqual(["working", 2027, 2030]);
  });

  it("does not call an at-home partner uncovered before anyone has retired", () => {
    const home = person({ id: "h", name: "Harper", salary: 0, retireAge: 30 });
    const [, lane] = buildLanes(input({ ...long, people: [person(), home] }), 0);
    expect(spans(lane.cover)).toEqual([
      ["not-working", 2027, 2029],
      ["gap", 2029, 2032],
      ["medicare", 2032, 2057],
    ]);
  });
});
