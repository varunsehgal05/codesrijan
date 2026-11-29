import test from "node:test";
import assert from "node:assert/strict";
import { dedupeHackathons } from "../src/lib/hackathonCatalog.ts";

test("distinct API arenas without optional title fields remain visible", () => {
  const arenas = [
    { id: "paid", name: "CodeSrijan Innovation Hackathon" },
    { id: "free", name: "CodeSrijan Impact Challenge" },
  ];

  assert.deepEqual(dedupeHackathons(arenas), arenas);
});

test("stable IDs are the primary dedupe key, including when names are identical", () => {
  const arenas = [
    { id: "one", name: "  Same Arena " },
    { id: "two", name: "same arena" },
    { id: "three" },
    { id: "four" },
    { id: "three", name: "A duplicate ID" },
  ];

  assert.deepEqual(dedupeHackathons(arenas).map((arena) => arena.id), ["one", "two", "three", "four"]);
});

test("items without stable IDs still deduplicate by non-empty labels", () => {
  const arenas = [
    { name: "  Legacy Arena " },
    { title: "legacy arena" },
    { name: "Another Arena" },
    {},
    {},
  ];

  assert.equal(dedupeHackathons(arenas).length, 4);
});
