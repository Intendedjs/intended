import { intent, expect, feature, type RunEvent } from "intended";
import { aProject, cli, runEvents } from "./helpers.ts";

const finals = (events: RunEvent[]) =>
  Object.fromEntries(
    events.flatMap((e) =>
      e.type === "intent:end" && e.final ? [[e.title, e.status]] : [],
    ),
  );
const loadErrors = (events: RunEvent[]) =>
  events.flatMap((e) => (e.type === "run:error" ? [e.message] : []));

feature("Promises", () => {
  intent(
    "steps, single-step bodies, matchers and top-level await all take promises",
  )
    .given(aProject("promises"))
    .when("running the promise forms", async ({ dir }) => ({
      run: await runEvents(dir, ["promise.intent.ts"]),
    }))
    .then(
      "awaited work passes, a rejection fails and a promise that never settles times out",
      ({ run }) =>
        expect(finals(run.events)).toEqual({
          "async steps merge resolved objects": "passed",
          "a returned promise is awaited": "passed",
          "resolves and rejects": "passed",
          "when.catching an async rejection": "passed",
          "a rejected promise fails the intent": "failed",
          "a promise that never settles times out": "timeout",
          "row 1 from an awaited source": "passed",
          "row 2 from an awaited source": "passed",
          "row 1 inside a feature": "passed",
          "row 2 inside a feature": "passed",
        }),
    );

  intent(
    "a feature body can be async, and intents declared after an await stay in their feature",
  )
    .given(aProject("promises"))
    .when("listing and running it", async ({ dir }) => ({
      list: JSON.parse(
        (await cli(dir, ["list", "--json", "async-feature.intent.ts"])).stdout,
      ) as { intents: { id: string; featureLocs?: string[] }[] },
      run: await runEvents(dir, ["async-feature.intent.ts"]),
    }))
    .then(
      "nested and sibling features keep their paths and locations",
      ({ list }) =>
        expect(
          list.intents.map((i) => [
            i.id.replace(/ \[\w+\]$/, ""),
            i.featureLocs,
          ]),
        ).toEqual([
          [
            "async-feature.intent.ts::sync > unaffected",
            ["async-feature.intent.ts:12:1"],
          ],
          [
            "async-feature.intent.ts::users > ada can sign in",
            ["async-feature.intent.ts:3:1"],
          ],
          [
            "async-feature.intent.ts::users > bob can sign in",
            ["async-feature.intent.ts:3:1"],
          ],
          [
            "async-feature.intent.ts::users > after starting a nested feature",
            ["async-feature.intent.ts:3:1"],
          ],
          [
            "async-feature.intent.ts::users > admins > an admin after an await",
            ["async-feature.intent.ts:3:1", "async-feature.intent.ts:6:3"],
          ],
        ]),
    )
    .and("they all run", ({ run }) =>
      expect(run.events.at(-1)).toMatchObject({
        type: "run:end",
        passed: 5,
        failed: 0,
      }),
    );

  intent(
    "an async feature body that throws or never settles is a load error, not a hang",
  )
    .given(aProject("promises"))
    .when("running both", async ({ dir }) => ({
      run: await runEvents(dir, ["async-broken.intent.ts", "stuck.intent.ts"]),
    }))
    .then("the rejection is reported for its file", ({ run }) =>
      expect(loadErrors(run.events)).toContain(
        "failed to load async-broken.intent.ts: could not load users",
      ),
    )
    .and("the stuck body is cut off at the intent timeout", ({ run }) =>
      expect(loadErrors(run.events)).toContain(
        "failed to load stuck.intent.ts: an async feature() body did not settle within 1000ms",
      ),
    );
});
