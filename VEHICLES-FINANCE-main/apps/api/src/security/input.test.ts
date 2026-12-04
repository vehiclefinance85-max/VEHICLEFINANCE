import { describe, expect, it } from "vitest";
import type { Request, Response } from "express";
import { rejectNul } from "../http/security.js";

const run = (req: Partial<Request>): unknown => {
  let err: unknown = null;
  try {
    rejectNul({ path: "/x", query: {}, body: undefined, ...req } as Request, {} as Response, () => undefined);
  } catch (e) {
    err = e;
  }
  return err;
};

describe("rejectNul (PostgreSQL cannot store NUL; it would become a 500)", () => {
  it("lets ordinary requests through", () => {
    expect(run({ query: { search: "Ravi", page: "2" }, body: { name: "A\tB", n: [1, { x: "ok" }] } })).toBeNull();
  });
  it("refuses a NUL in the path, query, body or a key", () => {
    expect(run({ path: "/customers/%00" })).toMatchObject({ status: 400 });
    expect(run({ query: { search: "a\u0000b" } })).toMatchObject({ status: 400 });
    expect(run({ body: { deep: { list: ["fine", "bad\u0000"] } } })).toMatchObject({ status: 400 });
    expect(run({ body: { "k\u0000ey": 1 } })).toMatchObject({ status: 400 });
  });
  it("refuses a malformed percent-escape in the path", () => {
    expect(run({ path: "/customers/%E0%A4%A" })).toMatchObject({ status: 400 });
  });
  it("refuses absurdly deep nesting instead of scanning it", () => {
    let v: unknown = "x";
    for (let i = 0; i < 5000; i++) v = { a: v };
    expect(run({ body: v })).toMatchObject({ status: 400 });
    let ok: unknown = "x";
    for (let i = 0; i < 10; i++) ok = { a: ok };
    expect(run({ body: ok })).toBeNull();
  });
});
