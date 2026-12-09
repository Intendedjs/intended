import { intent, expect } from "intended";

intent.each([
  { a: 1, b: 2, sum: 3 },
  { a: 2, b: 2, sum: 4 },
])("adding $a and $b", ({ a, b, sum }) => expect(a + b).toBe(sum));

intent
  .each([{ user: { name: "ada" }, price: 5 }])("$user.name pays $$$price")
  .given("a cart of $price", ({ price }) => ({ cart: [price] }))
  .when("$user.name pays", ({ cart }) => ({ paid: cart[0] }))
  .then("$$$price is paid", ({ paid, price }) => expect(paid).toBe(price));

intent.each([3, 4])("$value is below 4", ({ value }) =>
  expect(value).toBeLessThan(4),
);

intent.each(["x", "y"])("row $index is $value", ({ value }) =>
  expect(typeof value).toBe("string"),
);

intent.skip.each([1])("skipped $value", () => {});
