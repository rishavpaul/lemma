import assert from "node:assert/strict";
import test from "node:test";
import { caseOperations } from "../src/lib/case-operations.ts";

test("aligns each retry operation with the corresponding result", () => {
  assert.deepEqual(caseOperations({
    input: '[["RetryPolicy",[5,3,10]],["delayBeforeAttempt",[1]],["delayBeforeAttempt",[2]],["delayBeforeAttempt",[3]]]',
    expected: "[null,0,3,6]",
    actual: "[null,0,6,12]",
  }), [
    { call: "new RetryPolicy(5, 3, 10)", expected: "null", actual: "null" },
    { call: "delayBeforeAttempt(1)", expected: "0", actual: "0" },
    { call: "delayBeforeAttempt(2)", expected: "3", actual: "6" },
    { call: "delayBeforeAttempt(3)", expected: "6", actual: "12" },
  ]);
});

test("preserves large integers, nested values and quoted delimiters", () => {
  assert.deepEqual(caseOperations({
    input: String.raw`[["Store",[9223372036854775807]],["save",[["],\"",2],{"a":3}]]]`,
    expected: '[null,[9223372036854775806,{"a":[1,2]}]]',
    actual: '[null,[9223372036854775807,{"a":[1,2]}]]',
  }), [
    { call: "new Store(9223372036854775807)", expected: "null", actual: "null" },
    { call: String.raw`save(["],\"",2], {"a":3})`, expected: '[9223372036854775806,{"a":[1,2]}]', actual: '[9223372036854775807,{"a":[1,2]}]' },
  ]);
});

test("leaves clipped, missing and partial results in the original text view", () => {
  const input = '[["Counter",[]],["count",[]]]';
  const expected = "[null,1]";
  for (const actual of [undefined, "[null]", "[null,1... (980 chars)"]) {
    assert.equal(caseOperations({ input, expected, actual }), null);
  }
  assert.equal(caseOperations({ input, expected: "(any valid answer)", actual: "[null,1]" }), null);
});
