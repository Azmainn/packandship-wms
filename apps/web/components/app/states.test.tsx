import { InfoIcon, WarningCircleIcon } from "@phosphor-icons/react/ssr";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { EmptyState, ErrorState } from "./states";

/** The drawing itself: it is what differs between two weights of one icon. */
const drawing = (html: string) => /<path d="([^"]+)"/.exec(html)?.[1];

it("empty and error states draw Light icons (CLAUDE.md: Phosphor, Light)", () => {
  const light = drawing(renderToStaticMarkup(<InfoIcon weight="light" />));
  expect(light).toBeTruthy();
  expect(light).not.toBe(drawing(renderToStaticMarkup(<InfoIcon />)));
  expect(drawing(renderToStaticMarkup(<EmptyState title="Nothing here" />))).toBe(light);
  expect(drawing(renderToStaticMarkup(<ErrorState error={new Error("x")} />))).toBe(
    drawing(renderToStaticMarkup(<WarningCircleIcon weight="light" />)),
  );
});
