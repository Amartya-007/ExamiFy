import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function checkAiContention({ writer, waiting, observer, overlap }) {
  const owners = [randomUUID(), randomUUID()];
  const credits = [randomUUID(), randomUUID()];
  const requests = [randomUUID(), randomUUID()];
  await observer.query("insert into auth.users(id) values ($1),($2)", owners);
  for (const [i, id] of credits.entries()) {
    assert.equal(
      (await writer.query("select reserve_ai_credit($1,$2,'questions',0) as ok", [owners[i], id]))
        .rows[0].ok,
      true,
    );
  }
  const admit = (client, i) =>
    client.query(
      "select admit_ai_provider($1,$2,$3,'questions','openai','fixture','v1',60,$4)->>'status' as result",
      [
        owners[i],
        credits[i],
        requests[i],
        { userDay: 100, userMonth: 100, day: 100, month: 100, rpm: 10, concurrency: 10 },
      ],
    );
  const second = await overlap(
    async () => assert.equal((await admit(writer, 0)).rows[0].result, "ok"),
    () => admit(waiting, 1),
  );
  assert.equal(second.rows[0].result, "budget");
  console.log("PASS concurrent requests by different owners cannot exceed the global AI budget");
}
