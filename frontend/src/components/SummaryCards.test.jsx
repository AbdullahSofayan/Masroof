// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const requestLine = () =>
  document.querySelector(".hero-request-count").textContent;
import SummaryCards from "./SummaryCards";
import { today } from "../utils/formatters";

afterEach(cleanup);

const status = (count, total) => ({ count, total: String(total) });

describe("SummaryCards", () => {
  it("uses server totals as-is, with one button per timeframe", () => {
    render(
      <SummaryCards
        title="Company spend"
        totals={{
          "This month": {
            approved: status(3, 1500.5),
            pending: status(1, 450),
            rejected: status(1, 999),
          },
          "All time": {
            approved: status(70000, 348600000),
            pending: status(20000, 1000),
            rejected: status(16000, 5),
          },
        }}
      />,
    );
    const buttons = screen
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(buttons).toEqual(["This month", "All time"]);
    // Opens on All time, counting every request the server reported, not just one page.
    expect(requestLine()).toMatch(
      /^106,000 requests · Your complete expense picture/,
    );

    fireEvent.click(screen.getByRole("button", { name: "This month" }));
    expect(requestLine()).toBe("5 requests · This month");
  });

  it("still adds up an expense list with Daily / Weekly / All time", () => {
    const day = today();
    render(
      <SummaryCards
        expenses={[
          { amount: "10", status: "approved", date: `${day}T09:00:00Z` },
          { amount: "20", status: "pending", date: "2020-01-01T09:00:00Z" },
        ]}
      />,
    );
    const buttons = screen
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(buttons).toEqual(["Daily", "Weekly", "All time"]);
    expect(requestLine()).toMatch(/^2 requests/);
    fireEvent.click(screen.getByRole("button", { name: "Daily" }));
    expect(requestLine()).toBe("1 request · Today");
  });
});
