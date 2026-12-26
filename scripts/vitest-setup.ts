import { beforeEach } from "vitest";
import { hostPolicy } from "../src/lib/testing/adapters.ts";

beforeEach(() => {
  // Tests talk to fake servers on 127.0.0.1 and to example.org names: lenient unless a test opts in.
  hostPolicy.lenient = true;
  hostPolicy.resolver = null;
});
