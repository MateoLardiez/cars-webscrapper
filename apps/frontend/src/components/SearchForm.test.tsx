// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_FORM } from "../lib/searchForm.js";
import SearchForm from "./SearchForm.js";

// jsdom has no ResizeObserver, and Radix measures its checkboxes with one. The stub does nothing:
// the tests do not depend on sizes.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

type Props = ComponentProps<typeof SearchForm>;

// No catalog: the brand and model comboboxes stay disabled, so only the text fields are driven
function renderForm(overrides: Partial<Props> = {}) {
  const props: Props = {
    catalog: null,
    running: false,
    initialForm: EMPTY_FORM,
    onSubmit: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
  render(<SearchForm {...props} />);
  return props;
}

const submitButton = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Buscar en todos los sitios" });
const inputNamed = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SearchForm", () => {
  it("sends the filters typed by the user", () => {
    const { onSubmit } = renderForm();

    fireEvent.change(inputNamed("Precio (USD), mínimo"), { target: { value: "15.000" } });
    fireEvent.change(inputNamed("Precio (USD), máximo"), { target: { value: "20000" } });
    fireEvent.click(submitButton());

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ minPriceUsd: 15000, maxPriceUsd: 20000, brand: null, model: null }),
    );
  });

  it("shows the filters of the search it opens with", () => {
    renderForm({ initialForm: { ...EMPTY_FORM, minKm: "5000", minYear: "2018" } });

    expect(inputNamed("Kilometraje, mínimo").value).toBe("5000");
    expect(inputNamed("Año, mínimo").value).toBe("2018");
  });

  it("shows the message and does not send when the price range is inverted", () => {
    const { onSubmit } = renderForm();

    fireEvent.change(inputNamed("Precio (USD), mínimo"), { target: { value: "30000" } });
    fireEvent.change(inputNamed("Precio (USD), máximo"), { target: { value: "20000" } });
    fireEvent.click(submitButton());

    expect(screen.queryByText("Precio: el mínimo es mayor que el máximo")).not.toBeNull();
    expect(submitButton().disabled).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("shows the message and does not send when a number is not valid", () => {
    const { onSubmit } = renderForm();

    fireEvent.change(inputNamed("Kilometraje, máximo"), { target: { value: "mucho" } });

    expect(
      screen.queryByText("Kilometraje: usá solo números, con punto para los miles (ej. 15.000)"),
    ).not.toBeNull();
    expect(inputNamed("Kilometraje, máximo").getAttribute("aria-invalid")).toBe("true");
    expect(submitButton().disabled).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("locks the fields and offers to cancel while a search is running", () => {
    const { onCancel, onSubmit } = renderForm({ running: true });

    expect(inputNamed("Precio (USD), mínimo").disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "En ejecución…" }).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("does not offer to cancel when no search is running", () => {
    renderForm();

    expect(screen.queryByRole("button", { name: "Cancelar" })).toBeNull();
  });

  it("sends a search without filters when every field is empty", () => {
    const { onSubmit } = renderForm();

    fireEvent.click(submitButton());

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        minPriceUsd: null,
        maxPriceUsd: null,
        minKm: null,
        maxKm: null,
        minYear: null,
        maxYear: null,
        transmission: null,
        includeColors: [],
        excludeColors: [],
        brand: null,
        model: null,
      }),
    );
  });

  it("sends only the one filter that was filled", () => {
    const { onSubmit } = renderForm();

    fireEvent.change(inputNamed("Kilometraje, máximo"), { target: { value: "100000" } });
    fireEvent.click(submitButton());

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ maxKm: 100000, minKm: null, minPriceUsd: null, maxPriceUsd: null }),
    );
  });

  it("marks each of the eight filters as optional", () => {
    renderForm();

    expect(screen.getAllByText("(opcional)")).toHaveLength(8);
  });
});
