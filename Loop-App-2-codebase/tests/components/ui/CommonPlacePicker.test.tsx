import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import CommonPlacePicker from "@/components/ui/CommonPlacePicker";

describe("CommonPlacePicker sheet", () => {
  it("opens an app-styled sheet with exactly the 10 common places plus Other", () => {
    render(
      <CommonPlacePicker
        label="Destination"
        value=""
        onPick={vi.fn()}
        onOther={vi.fn()}
        isDark={false}
        variant="pill"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Destination common places" }));
    expect(screen.getByRole("dialog", { name: "Destination common places" })).toBeInTheDocument();
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "VIT-AP Campus",
      "Vijayawada Railway Station",
      "Vijayawada Bus Stand",
      "Vijayawada Airport",
      "Secretariat",
      "Mangalagiri",
      "Tadepalli",
      "Vijayawada",
      "PVP Mall",
      "Trendset Mall",
      "Other — type your own",
    ]);
    // No native select anywhere in the picker.
    expect(document.querySelector("select")).toBeNull();
  });

  it("picks a place, marks the selected row, and closes", () => {
    const onPick = vi.fn();
    render(
      <CommonPlacePicker
        label="Starting Point"
        value="VIT-AP Campus"
        onPick={onPick}
        onOther={vi.fn()}
        isDark
        variant="pill"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Starting Point common places" }));
    expect(screen.getByRole("option", { name: /VIT-AP Campus/ })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    fireEvent.click(screen.getByRole("option", { name: "Trendset Mall" }));
    expect(onPick).toHaveBeenCalledWith("Trendset Mall");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("search filters by label and alias; Other hands back to free text", () => {
    const onOther = vi.fn();
    render(
      <CommonPlacePicker
        label="Destination"
        value=""
        onPick={vi.fn()}
        onOther={onOther}
        isDark={false}
        isPaper
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Destination common places" }));
    fireEvent.change(screen.getByLabelText("Search common places"), {
      target: { value: "bza" },
    });
    expect(screen.getByRole("option", { name: "Vijayawada Railway Station" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "PVP Mall" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: /Other/ }));
    expect(onOther).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Escape closes the sheet", () => {
    render(
      <CommonPlacePicker
        label="Destination"
        value=""
        onPick={vi.fn()}
        onOther={vi.fn()}
        isDark
        variant="pill"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Destination common places" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
