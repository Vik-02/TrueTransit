// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { route } from "@/lib/route";
import rideSystems from "./fixtures/ridesystems-vehicles.json";
import { parseRideSystemsVehicles } from "@/services/translocPoller";
import { LiveController } from "@/lib/live/controller";

/** A snapshot with the two live Gold Line buses from the fixture. */
function liveSnapshot() {
  const fixes = parseRideSystemsVehicles(rideSystems, { routeIds: ["67"] });
  const live = new LiveController(() => Math.max(...fixes.map((f) => f.timestamp)) + 2000);
  live.ingest({ configured: true, status: "live", stale: false, vehicles: fixes });
  return live.getSnapshot();
}
import { ReportDialog } from "@/components/dashboard/report-dialog";

describe("ReportDialog selectors", () => {
  it("allows choosing a stop and shuttle from dropdowns above the dialog", async () => {
    const user = userEvent.setup();
    const sim = liveSnapshot();

    render(<ReportDialog sim={sim} selectedStop={0} />);
    await user.click(screen.getByRole("button", { name: /Report an issue/i }));

    const stopSelect = screen.getByRole("combobox", { name: "Stop or location" });
    await user.click(stopSelect);
    const stopList = await screen.findByRole("listbox");
    const selectedStop = within(stopList).getByRole("option", { name: route.stops[0].name });
    expect(selectedStop).toHaveAttribute("aria-selected", "true");
    expect(selectedStop.querySelector("svg")).not.toBeNull();

    const stopName = route.stops[1].name;
    await user.click(within(stopList).getByRole("option", { name: stopName }));

    expect(stopSelect).toHaveTextContent(stopName);

    const shuttleSelect = screen.getByRole("combobox", { name: "Shuttle" });
    await user.click(shuttleSelect);
    const shuttleList = await screen.findByRole("listbox");
    const shuttleName = `${sim.vehicles[0].label} (${sim.vehicles[0].id})`;
    await user.click(within(shuttleList).getByRole("option", { name: shuttleName }));

    expect(shuttleSelect).toHaveTextContent(shuttleName);
  });

  it("raises the select positioner above the report dialog stacking layer", async () => {
    const user = userEvent.setup();
    const sim = liveSnapshot();

    render(<ReportDialog sim={sim} selectedStop={0} />);
    await user.click(screen.getByRole("button", { name: /Report an issue/i }));
    await user.click(screen.getByRole("combobox", { name: "Stop or location" }));

    const popup = await screen.findByRole("listbox");
    expect(popup.parentElement?.parentElement).toHaveClass("z-[1400]");
  });
});
