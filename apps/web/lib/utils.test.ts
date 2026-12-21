import { describe, expect, it } from "vitest";
import { cn } from "./utils";

describe("cn", () => {
  it("keeps our own font size next to a text colour", () => {
    expect(cn("text-grid", "text-foreground")).toBe("text-grid text-foreground");
  });

  it("lets the later class of the same group win", () => {
    expect(cn("text-sm", "text-grid")).toBe("text-grid");
    expect(cn("rounded-full", "rounded-control")).toBe("rounded-control");
    expect(cn("bg-card", "bg-primary")).toBe("bg-primary");
  });
});
