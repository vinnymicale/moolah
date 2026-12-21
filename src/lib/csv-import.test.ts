import { describe, it, expect } from "vitest";
import {
  parseBankCsv,
  parseAmountCell,
  parseDateCell,
  guessCategoryName,
  splitCsv,
  MAX_ROWS,
} from "./csv-import";

const DISCOVER = `Transaction Date,Transaction Description,Transaction Type,Debit,Credit
5/31/2026,CUMBERLAND -U5 TIVERTON RI ATM Fee,Debit,$3.50 ,0
5/28/2026,Early Pay PAYROLL ACH from ANALEX CORP,Credit,0,"$3,085.92 "
5/26/2026,SPOTIFY P42DA18,Debit,$13.90 ,0
5/5/2026,Check 175,Debit,"$2,500.00 ",0`;

describe("splitCsv", () => {
  it("respects quoted fields containing commas", () => {
    const grid = splitCsv(`a,b,c\n1,"2,200.00",3`);
    expect(grid[1]).toEqual(["1", "2,200.00", "3"]);
  });

  it("drops blank lines", () => {
    const grid = splitCsv("a,b\n\n1,2\n");
    expect(grid).toHaveLength(2);
  });

  it("unescapes doubled quotes inside a quoted field", () => {
    const grid = splitCsv(`a\n"She said ""hi"""`);
    expect(grid[1]).toEqual([`She said "hi"`]);
  });
});

describe("parseAmountCell", () => {
  it("strips $, commas and whitespace", () => {
    expect(parseAmountCell("$3,085.92 ")).toBe(3085.92);
  });
  it("treats 0 and blanks as null", () => {
    expect(parseAmountCell("0")).toBeNull();
    expect(parseAmountCell(" ")).toBeNull();
    expect(parseAmountCell(undefined)).toBeNull();
  });
  it("handles negatives and accounting parens", () => {
    expect(parseAmountCell("-12.50")).toBe(-12.5);
    expect(parseAmountCell("(45.00)")).toBe(-45);
  });
});

describe("parseDateCell", () => {
  it("parses US M/D/YYYY", () => {
    expect(parseDateCell("5/31/2026")).toBe("2026-05-31");
    expect(parseDateCell("3/4/2026")).toBe("2026-03-04");
  });
  it("parses ISO", () => {
    expect(parseDateCell("2026-05-31")).toBe("2026-05-31");
  });
  it("expands two-digit years", () => {
    expect(parseDateCell("1/2/26")).toBe("2026-01-02");
  });
  it("rejects garbage and impossible dates", () => {
    expect(parseDateCell("not a date")).toBeNull();
    expect(parseDateCell("2/30/2026")).toBeNull();
  });
});

describe("parseBankCsv - Discover debit/credit format", () => {
  const result = parseBankCsv(DISCOVER);

  it("detects the debit/credit format", () => {
    expect(result.format).toMatch(/debit/i);
  });

  it("classifies debits as expenses and credits as income", () => {
    expect(result.rows).toEqual([
      { date: "2026-05-31", description: "CUMBERLAND -U5 TIVERTON RI ATM Fee", amount: 3.5, type: "EXPENSE" },
      { date: "2026-05-28", description: "Early Pay PAYROLL ACH from ANALEX CORP", amount: 3085.92, type: "INCOME" },
      { date: "2026-05-26", description: "SPOTIFY P42DA18", amount: 13.9, type: "EXPENSE" },
      { date: "2026-05-05", description: "Check 175", amount: 2500, type: "EXPENSE" },
    ]);
  });
});

describe("parseBankCsv - single signed amount format", () => {
  const csv = `Date,Description,Amount
2026-01-10,Coffee Shop,-4.50
2026-01-11,Paycheck,1500.00`;
  const result = parseBankCsv(csv);

  it("uses the sign to determine direction", () => {
    expect(result.rows).toEqual([
      { date: "2026-01-10", description: "Coffee Shop", amount: 4.5, type: "EXPENSE" },
      { date: "2026-01-11", description: "Paycheck", amount: 1500, type: "INCOME" },
    ]);
  });
});

describe("parseBankCsv - type indicator column", () => {
  // A single signed amount plus an explicit Type column: the indicator wins over
  // the sign, so a positive amount marked "Withdrawal" is still an expense.
  const csv = `Date,Description,Amount,Type
2026-02-01,Refund,25.00,Deposit
2026-02-02,Store,40.00,Withdrawal`;
  const result = parseBankCsv(csv);

  it("uses the indicator to set direction regardless of sign", () => {
    expect(result.rows).toEqual([
      { date: "2026-02-01", description: "Refund", amount: 25, type: "INCOME" },
      { date: "2026-02-02", description: "Store", amount: 40, type: "EXPENSE" },
    ]);
  });

  it("falls back to the sign when the indicator is unrecognised", () => {
    const csv = `Date,Description,Amount,Type
2026-02-03,Mystery,-9.00,Adjustment`;
    expect(parseBankCsv(csv).rows).toEqual([
      { date: "2026-02-03", description: "Mystery", amount: 9, type: "EXPENSE" },
    ]);
  });
});

describe("parseBankCsv - single debit/credit column", () => {
  const csv = `Date,Description,Withdrawal
2026-03-01,ATM,20.00`;
  const result = parseBankCsv(csv);

  it("labels the format and classifies a lone withdrawal column as expense", () => {
    expect(result.format).toBe("Single debit/credit column");
    expect(result.rows).toEqual([
      { date: "2026-03-01", description: "ATM", amount: 20, type: "EXPENSE" },
    ]);
  });
});

describe("parseBankCsv - error handling", () => {
  it("reports an empty file", () => {
    expect(parseBankCsv("")).toEqual({ rows: [], skipped: [], format: "Empty file", truncated: false, positiveMeans: null });
  });


  it("skips rows with bad dates or no amount", () => {
    const csv = `Transaction Date,Transaction Description,Debit,Credit
not-a-date,Bad row,$5.00 ,0
5/1/2026,Empty amounts,0,0`;
    const result = parseBankCsv(csv);
    expect(result.rows).toHaveLength(0);
    expect(result.skipped).toHaveLength(2);
  });

  it("reports an unrecognised header", () => {
    const result = parseBankCsv("foo,bar\n1,2");
    expect(result.format).toBe("Unrecognised");
    expect(result.rows).toHaveLength(0);
  });

  it("stops at MAX_ROWS and flags the result as truncated", () => {
    const lines = ["Date,Description,Amount"];
    for (let i = 0; i < MAX_ROWS + 50; i++) lines.push(`5/1/2026,Row ${i},-1.00`);
    const result = parseBankCsv(lines.join("\n"));
    expect(result.rows).toHaveLength(MAX_ROWS);
    expect(result.truncated).toBe(true);
  });

  it("does not flag a file that fits under the cap", () => {
    expect(parseBankCsv(DISCOVER).truncated).toBe(false);
  });
});

describe("guessCategoryName", () => {
  it("maps known merchants to default categories", () => {
    expect(guessCategoryName("SPOTIFY P42DA18", "EXPENSE")).toBe("Subscriptions");
    expect(guessCategoryName("ACH Withdrawal PROG DIRECT INS INS PREM", "EXPENSE")).toBe("Insurance");
    expect(guessCategoryName("Early Pay PAYROLL ACH from ANALEX CORP", "INCOME")).toBe("Salary");
    expect(guessCategoryName("Early Pay RIREFUND ACH from RI TAX DIVISION", "INCOME")).toBe("Refund");
  });
  it("returns null when nothing matches", () => {
    expect(guessCategoryName("ACH Withdrawal VENMO PAYMENT", "EXPENSE")).toBeNull();
  });
});

describe("credit card exports", () => {
  it("reads Chase payments as money in and sales as spending", () => {
    const { rows } = parseBankCsv(
      "Transaction Date,Post Date,Description,Category,Type,Amount,Memo\n" +
        "12/01/2026,12/02/2026,COFFEE,Food,Sale,-4.50,\n" +
        "12/03/2026,12/03/2026,Payment Thank You,,Payment,500.00,\n",
    );
    expect(rows.map((r) => r.type)).toEqual(["EXPENSE", "INCOME"]);
  });

  const discover =
    "Trans. Date,Post Date,Description,Amount,Category\n" +
    "12/01/2026,12/02/2026,COFFEE,4.50,Restaurants\n" +
    "12/02/2026,12/02/2026,BOOKS,20.00,Merchandise\n" +
    "12/03/2026,12/03/2026,INTERNET PAYMENT - THANK YOU,-500.00,Payments and Credits\n";

  it("spots a file that lists purchases as positive amounts", () => {
    const res = parseBankCsv(discover);
    expect(res.positiveMeans).toBe("EXPENSE");
    expect(res.rows.map((r) => r.type)).toEqual(["EXPENSE", "EXPENSE", "INCOME"]);
  });

  it("lets the user overrule the guess", () => {
    const res = parseBankCsv(discover, { positiveMeans: "INCOME" });
    expect(res.rows.map((r) => r.type)).toEqual(["INCOME", "INCOME", "EXPENSE"]);
  });

  it("keeps the usual bank convention for a checking export that pays a card", () => {
    const res = parseBankCsv(
      "Date,Description,Amount\n2026-12-01,PAYROLL,2000\n2026-12-02,CHASE AUTOPAY PAYMENT,-300\n2026-12-03,RENT,-900\n",
    );
    expect(res.positiveMeans).toBe("INCOME");
  });

  it("has nothing to ask when the columns already say which way money moved", () => {
    const res = parseBankCsv("Date,Description,Debit,Credit\n2026-12-01,COFFEE,4.50,\n");
    expect(res.positiveMeans).toBeNull();
  });
});

it("reads a refund in Moolah's own export as money in", () => {
  const { rows } = parseBankCsv("Date,Type,Amount,Description\n2026-12-01,REFUND,30,Costco\n2026-12-02,EXPENSE,80,Costco\n");
  expect(rows.map((r) => [r.type, r.amount])).toEqual([["INCOME", 30], ["EXPENSE", 80]]);
});
