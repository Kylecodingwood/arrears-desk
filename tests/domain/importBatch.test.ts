import { describe, expect, it } from "vitest";

import { mappingProblem, suggestMapping } from "@/domain/importBatch";

const HEADER = ["Client", "Development", "Block", "Unit Ref", "Owner 1", "Owner 2", "Owner Email", "Owner Phone",
  "Corr Address 1", "Corr Address 2", "Corr Town", "Corr County", "Corr Postcode", "Demand Ref", "Demand Type",
  "Period", "Amount", "Paid", "Due Date", "Notes"];

describe("column mapping", () => {
  it("is suggested from the header names", () => {
    const m = suggestMapping(HEADER);
    expect(m.client).toBe(0);
    expect(m.dueDate).toBe(18);
    expect(m.notes).toBe(19);
    expect(Object.keys(m)).toHaveLength(20);
    expect(mappingProblem(m, HEADER.length)).toBeNull();
  });
  it("needs the Client column first, then the other required fields", () => {
    const m = suggestMapping(HEADER);
    delete m.client;
    expect(mappingProblem(m, HEADER.length)?.code).toBe("client_column_required");
    delete m.amount;
    expect(mappingProblem({ ...m, client: 0 }, HEADER.length)?.code).toBe("required_column_missing");
  });
  it("refuses one column for two fields and columns that do not exist", () => {
    expect(mappingProblem({ ...suggestMapping(HEADER), notes: 0 }, HEADER.length)?.code).toBe("mapping_duplicate_column");
    expect(mappingProblem({ ...suggestMapping(HEADER), notes: 40 }, HEADER.length)?.code).toBe("mapping_column_invalid");
  });
});
