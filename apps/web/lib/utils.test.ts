import { describe, expect, it } from "vitest";
import { cn } from "./utils";

describe("cn", () => {
  it("keeps our own font size next to a text colour", () => {
    expect(cn("text-md", "text-foreground")).toBe("text-md text-foreground");
  });

  it("lets the later class of the same group win", () => {
    expect(cn("text-sm", "text-md")).toBe("text-md");
    expect(cn("rounded-full", "rounded-control")).toBe("rounded-control");
    expect(cn("rounded-frame", "rounded-row")).toBe("rounded-row");
    expect(cn("shadow-raised", "shadow-control")).toBe("shadow-control");
    expect(cn("bg-card", "bg-primary")).toBe("bg-primary");
  });
});
