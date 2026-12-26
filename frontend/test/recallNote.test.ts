import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Batch } from "../src/lib/chain/ledger";
import { RecallNote } from "../src/components/wallet/BatchHead";

const NOW = 1_800_000_000;
const note = (over: Partial<Batch>, isAdmin = false) => {
  const batch: Batch = {
    id: 1, manufacturer: "0x1", name: "Paracetamol", lot: "DEMO-1", expiry: 2e9,
    recalled: true, recallClearAfter: null, createdAt: 1, packs: [], shipments: 0, ...over,
  };
  return renderToStaticMarkup(React.createElement(RecallNote, { batch, now: NOW, isAdmin }));
};

describe("recall note", () => {
  it("is absent when the batch is not recalled", () => {
    expect(note({ recalled: false })).toBe("");
  });

  it("says releasing a pack does not lift the recall, and who acts first", () => {
    expect(note({})).toContain("Releasing a pack does not lift the recall.");
    expect(note({})).toContain("Quality wallet must propose clearing");
  });

  it("gives the time the admin can confirm while the wait runs", () => {
    expect(note({ recallClearAfter: NOW + 60 })).toContain("can confirm it from");
  });

  it("sends other wallets to the admin once the wait is over", () => {
    expect(note({ recallClearAfter: NOW })).toContain("Connect the admin wallet");
    expect(note({ recallClearAfter: NOW }, true)).toContain("Confirm clear to lift the recall");
  });
});
