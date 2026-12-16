/**
 * Compare button: an icon in the main toolbar that a host turns on and drives
 * through `Viewer.setCompareButton`. The renderer only draws what it is given
 * (enabled, active, the tooltip) and reports clicks; what comparing means is
 * the host's (ocp_viewer's compare mode).
 */
import { describe, test, expect, afterEach, vi } from "vitest";
import { setupViewer, cleanup } from "../helpers/setup.js";

let testContext = null;

afterEach(() => {
  if (testContext) {
    cleanup(testContext);
    testContext = null;
  }
});

function setup() {
  testContext = setupViewer();
  return testContext.viewer;
}

/** The compare button as the user meets it: its tooltip span, frame and input. */
function compareButton(viewer) {
  const input = viewer.display.container.querySelector(
    ".tcv_cad_toolbar .tcv_button_compare",
  );
  if (input === null) return null;
  const html = input.closest(".tcv_tooltip");
  return {
    input,
    html,
    frame: input.parentElement,
    visible: html.style.display !== "none",
    tooltip: html.getAttribute("data-tooltip"),
  };
}

describe("Compare button", () => {
  test("is not shown until the host turns it on", () => {
    const viewer = setup();
    const button = compareButton(viewer);
    expect(button === null || !button.visible).toBe(true);
  });

  test("is shown in the toolbar once the host turns it on", () => {
    const viewer = setup();
    viewer.setCompareButton({
      enabled: true,
      active: false,
      title: "Compare versions  O",
      onClick: () => {},
    });
    const button = compareButton(viewer);
    expect(button.visible).toBe(true);
    expect(button.tooltip).toBe("Compare versions  O");
  });

  test("is greyed with the host's reason and ignores clicks while disabled", () => {
    const viewer = setup();
    const onClick = vi.fn();
    viewer.setCompareButton({
      enabled: false,
      active: false,
      title: "no baseline: shift-click a tab",
      onClick,
    });
    const button = compareButton(viewer);
    expect(button.visible).toBe(true);
    expect(button.tooltip).toBe("no baseline: shift-click a tab");
    expect(button.input.getAttribute("aria-disabled")).toBe("true");
    expect(button.frame.classList.contains("tcv_btn_disabled")).toBe(true);
    button.input.click();
    expect(onClick).not.toHaveBeenCalled();
  });

  test("calls the host on a click while enabled", () => {
    const viewer = setup();
    const onClick = vi.fn();
    viewer.setCompareButton({ enabled: true, active: false, onClick });
    const button = compareButton(viewer);
    expect(button.input.getAttribute("aria-disabled")).toBe("false");
    expect(button.frame.classList.contains("tcv_btn_disabled")).toBe(false);
    button.input.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  test("is shown pressed while the host says compare is on", () => {
    const viewer = setup();
    const set = (active) =>
      viewer.setCompareButton({ enabled: true, active, onClick: () => {} });
    set(true);
    expect(
      compareButton(viewer).frame.classList.contains("tcv_btn_click2"),
    ).toBe(true);
    set(false);
    expect(
      compareButton(viewer).frame.classList.contains("tcv_btn_click2"),
    ).toBe(false);
  });

  test("is hidden again, separator and all, when the host turns it off", () => {
    const viewer = setup();
    const separators = () =>
      [
        ...viewer.display.container.querySelectorAll(
          ".tcv_cad_toolbar .tcv_separator",
        ),
      ].filter((separator) => separator.style.display !== "none").length;
    const before = separators();
    viewer.setCompareButton({
      enabled: true,
      active: false,
      onClick: () => {},
    });
    expect(separators()).toBe(before + 1);
    viewer.setCompareButton(null);
    expect(compareButton(viewer).visible).toBe(false);
    expect(separators()).toBe(before);
  });

  test("takes its room in the toolbar: a width that just fitted the toolbar collapses it", () => {
    const viewer = setup();
    const display = viewer.display;
    const collapsed = () =>
      [
        ...display.container.querySelectorAll(".tcv_cad_toolbar .tcv_ellipsis"),
      ].some((ellipsis) => !ellipsis.classList.contains("tcv_unvisible"));
    // The narrowest width at which the toolbar without the button is not collapsed.
    let width = 300;
    for (; width < 1200; width += 10) {
      display.updateToolbarCollapse(width);
      if (!collapsed()) break;
    }
    expect(collapsed()).toBe(false);

    viewer.setCompareButton({
      enabled: true,
      active: false,
      onClick: () => {},
    });
    display.updateToolbarCollapse(width);
    expect(collapsed()).toBe(true);
  });
});
