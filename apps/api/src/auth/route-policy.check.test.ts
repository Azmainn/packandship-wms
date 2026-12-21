import "reflect-metadata";
import { Controller, Get, Module, Post } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { Can, Public } from "./decorators";
import { RoutePolicyCheck } from "./route-policy.check";

@Controller("v1/good")
class Good {
  @Get()
  @Can("orders.read")
  read() {}

  @Post()
  @Public()
  open() {}

  helper() {} // not a route
}

@Public()
@Controller("health-like")
class ClassPublic {
  @Get()
  get() {}
}

@Controller("v1/bad")
class Bad {
  @Get("none")
  none() {}

  @Get("both")
  @Public()
  @Can("orders.read")
  both() {}

  @Get("unknown")
  // @ts-expect-error not an action
  @Can("orders.delete")
  unknown() {}
}

async function checkFor(...controllers: (new () => unknown)[]) {
  @Module({ imports: [DiscoveryModule], controllers, providers: [RoutePolicyCheck] })
  class M {}
  const ref = await Test.createTestingModule({ imports: [M] }).compile();
  return ref.get(RoutePolicyCheck);
}

describe("route policy boot check (spec 0005 AC-2)", () => {
  it("accepts @Can or @Public on each route, from the method or the class", async () => {
    const check = await checkFor(Good, ClassPublic);
    expect(check.problems()).toEqual([]);
    expect(() => check.onApplicationBootstrap()).not.toThrow();
  });

  it("refuses to start with a route that has neither, both, or an unknown action", async () => {
    const check = await checkFor(Good, Bad);
    expect(check.problems()).toEqual([
      { route: "Bad.none", problem: "no @Can or @Public" },
      { route: "Bad.both", problem: "both @Can and @Public" },
      { route: "Bad.unknown", problem: "unknown action" },
    ]);
    expect(() => check.onApplicationBootstrap()).toThrow(/Bad\.none: no @Can or @Public/);
  });

  it("refuses a second @Can on the same route instead of replacing the first", () => {
    expect(() => {
      class Twice {
        @Can("orders.read")
        @Can("orders.create")
        list() {}
      }
      return Twice;
    }).toThrow(/@Can used twice on list/);
  });
});
