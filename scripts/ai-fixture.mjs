import { createServer } from "node:http";
import { once } from "node:events";
// Use the committed example policy so this script works without ai-policy.local.json.
import localPolicy from "../lib/ai-policy.example.json" with { type: "json" };

export const fixturePolicy = JSON.stringify({ ...localPolicy, fallback: false });

const categories = [
  "Communication Skills",
  "Technical Knowledge",
  "Problem Solving",
  "Cultural Fit",
  "Confidence and Clarity",
];

export async function startAiFixture() {
  const calls = { questions: 0, feedback: 0 };
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== "POST" || request.url !== "/v1/responses") {
        response.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      const name = body.text?.format?.name;
      if (name !== "questions" && name !== "feedback") {
        response.writeHead(400).end();
        return;
      }
      calls[name]++;
      const answer =
        name === "questions"
          ? {
              questions: Array.from(
                { length: JSON.parse(body.input).amount },
                (_, i) => "Explain trade-off " + (i + 1) + ".",
              ),
            }
          : {
              totalScore: 75,
              evidence: JSON.parse(body.input)
                .transcript.find((t) => t.role === "user" && t.content.trim())
                .content.trim()
                .slice(0, 80),
              rubric: Object.fromEntries(
                categories.map((category) => [
                  category,
                  {
                    score: 75,
                    comment: "Explain why you chose this approach.",
                  },
                ]),
              ),
              strengths: ["Clear sequence of steps."],
              areasForImprovement: ["Provide evidence from a concrete example."],
              finalAssessment: "A clear answer with room for more detail.",
            };
      response.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          id: "resp_examify_fixture",
          object: "response",
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify(answer),
                  annotations: [],
                },
              ],
            },
          ],
        }),
      );
    } catch {
      response.writeHead(400).end();
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    server,
    calls,
    url: "http://127.0.0.1:" + server.address().port + "/v1",
  };
}
