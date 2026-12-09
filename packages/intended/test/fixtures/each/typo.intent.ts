import { intent } from "intended";

intent.each([{ a: 1 }])("uses $b", () => {});
