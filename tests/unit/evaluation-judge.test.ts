import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  createJudgeChat,
  JUDGE_PROMPT_VERSION,
  judgeAnswer,
  judgePromptIdentity,
} from "../../scripts/evaluation/judge.js";

interface Captured {
  body: Record<string, unknown> | null;
}

let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) =>
    server ? server.close(() => resolve()) : resolve(),
  );
  server = undefined;
});

/** Minimal Ollama /api/chat that answers `content` and records the body. */
async function judgeServer(
  content: string,
): Promise<{ url: string; captured: Captured }> {
  const captured: Captured = { body: null };
  server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      captured.body = JSON.parse(raw) as Record<string, unknown>;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          model: "judge-model",
          message: { role: "assistant", content },
          done: true,
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, captured };
}

const input = {
  question: "¿Cuántas horas dura el curso?",
  context: [{ chunkId: "chunk-a", text: "Duración de 600 horas." }],
  answer: "El curso dura 600 horas.",
  today: "29/11/2026",
};

describe("dictamen B: reference-free judge", () => {
  it("parses a valid verdict", async () => {
    const { url, captured } = await judgeServer(
      JSON.stringify({
        faithfulness: 1,
        answerRelevancy: 0.9,
        unsupportedClaims: [],
      }),
    );
    const verdict = await judgeAnswer(
      { chat: createJudgeChat({ baseUrl: url, model: "judge-model" }) },
      input,
    );
    expect(verdict).toEqual({
      faithfulness: 1,
      answerRelevancy: 0.9,
      unsupportedClaims: [],
    });
    expect(captured.body).toMatchObject({
      model: "judge-model",
      format: "json",
      options: { temperature: 0 },
    });
  });

  it("clamps out-of-range scores", async () => {
    const { url } = await judgeServer(
      JSON.stringify({
        faithfulness: 1.4,
        answerRelevancy: -0.2,
        unsupportedClaims: ["algo"],
      }),
    );
    const verdict = await judgeAnswer(
      { chat: createJudgeChat({ baseUrl: url, model: "judge-model" }) },
      input,
    );
    expect(verdict.faithfulness).toBe(1);
    expect(verdict.answerRelevancy).toBe(0);
    expect(verdict.unsupportedClaims).toEqual(["algo"]);
  });

  it("accepts a verdict wrapped in a code fence", async () => {
    const { url } = await judgeServer(
      '```json\n{"faithfulness": 0.85, "answerRelevancy": 1}\n```',
    );
    const verdict = await judgeAnswer(
      { chat: createJudgeChat({ baseUrl: url, model: "judge-model" }) },
      input,
    );
    expect(verdict).toEqual({
      faithfulness: 0.85,
      answerRelevancy: 1,
      unsupportedClaims: [],
    });
  });

  it("rejects a verdict without both scores", async () => {
    const { url } = await judgeServer(JSON.stringify({ faithfulness: 1 }));
    await expect(
      judgeAnswer(
        { chat: createJudgeChat({ baseUrl: url, model: "judge-model" }) },
        input,
      ),
    ).rejects.toThrow(/juez/);
  });

  it("does not include the expected answer in the request body", async () => {
    const { url, captured } = await judgeServer(
      JSON.stringify({ faithfulness: 1, answerRelevancy: 1 }),
    );
    await judgeAnswer(
      { chat: createJudgeChat({ baseUrl: url, model: "judge-model" }) },
      input,
    );
    const body = JSON.stringify(captured.body);
    expect(body).not.toMatch(/requiredFacts|expected|esperad/i);
    const messages = captured.body?.messages as Array<{ content: string }>;
    const user = JSON.parse(messages.at(-1)?.content ?? "{}");
    expect(Object.keys(user).sort()).toEqual([
      "answer",
      "context",
      "question",
      "today",
    ]);
  });

  it("versions its prompt", () => {
    const identity = judgePromptIdentity();
    expect(identity.version).toBe(JUDGE_PROMPT_VERSION);
    expect(identity.hash).toMatch(/^[0-9a-f]{12}$/);
  });
});
