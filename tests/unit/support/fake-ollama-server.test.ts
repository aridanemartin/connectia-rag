import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decideResponse,
  type FakeOllamaServer,
  startFakeOllamaServer,
} from "../../support/fake-ollama-server.js";

let server: FakeOllamaServer | undefined;

afterEach(async () => {
  await server?.stop();
  server = undefined;
  vi.restoreAllMocks();
});

function dot(left: number[], right: number[]): number {
  return left.reduce(
    (sum, value, index) => sum + value * (right[index] ?? 0),
    0,
  );
}

describe("fake Ollama evaluation protocol", () => {
  it("returns deterministic batched embeddings with useful lexical similarity", async () => {
    server = await startFakeOllamaServer();
    const response = await fetch(`${server.url}/api/embed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "fake-embed-model",
        input: [
          "horario de Ciberseguridad",
          "horario del curso de Ciberseguridad 26-27",
          "precio de un billete de avión intergaláctico",
        ],
        dimensions: 1024,
      }),
    });
    const body = (await response.json()) as {
      embedding?: number[];
      embeddings?: number[][];
    };

    expect(body.embeddings).toHaveLength(3);
    expect(body.embedding).toHaveLength(1024);
    const [question, related, unrelated] = body.embeddings ?? [];
    if (!question || !related || !unrelated) {
      throw new Error("Missing batched embeddings");
    }
    expect(question).toHaveLength(1024);
    expect(related).toHaveLength(1024);
    expect(unrelated).toHaveLength(1024);
    expect(dot(question, related)).toBeGreaterThan(
      dot(question, unrelated) * 2,
    );
    expect(dot(question, unrelated)).toBeLessThan(0.6);

    const repeated = await fetch(`${server.url}/api/embed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "fake-embed-model",
        input: ["horario de Ciberseguridad"],
        dimensions: 1024,
      }),
    });
    const repeatedBody = (await repeated.json()) as {
      embeddings?: number[][];
    };
    expect(repeatedBody.embeddings?.[0]).toEqual(question);
  });

  it("grounds known answers in context and reports an expired deadline without URLs", async () => {
    server = await startFakeOllamaServer();
    const context = [
      {
        chunkId: "ciber-chunk",
        text: "En el curso 26-27 se impartirá entre las 8:00 y las 14:00.",
        documentTitle: "Ciberseguridad",
        section: "Estructura del Curso",
      },
      {
        chunkId: "matricula-chunk",
        text: "Matrícula de nuevo ingreso: del 2 al 9 de julio de 2026.",
        documentTitle: "Matrícula Ciclos Formativos",
        section: "¿A quién va dirigido?",
      },
    ];
    const ask = async (question: string) => {
      const baseUrl = server?.url;
      if (!baseUrl) throw new Error("Missing fake Ollama URL");
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "fake-chat-model",
          messages: [
            { role: "system", content: "grounding" },
            {
              role: "user",
              content: JSON.stringify({ question, context }),
            },
          ],
        }),
      });
      const body = (await response.json()) as {
        message: { content: string };
      };
      return JSON.parse(body.message.content) as {
        status: string;
        answer: string | null;
        citedChunkIds: string[];
      };
    };

    const schedule = await ask(
      "¿Cuál es el horario del curso de especialización en Ciberseguridad?",
    );
    expect(schedule.status).toBe("found");
    expect(schedule.answer).toContain("8:00");
    expect(schedule.answer).toContain("14:00");
    expect(schedule.citedChunkIds).toEqual(["ciber-chunk"]);

    const deadline = await ask(
      "¿Sigue abierto el plazo de matrícula de nuevo ingreso en ciclos formativos?",
    );
    expect(deadline.status).toBe("found");
    expect(deadline.answer).toContain("2 al 9 de julio de 2026");
    expect(deadline.answer).toMatch(/ya ha pasado|había finalizado/iu);
    expect(deadline.citedChunkIds).toEqual(["matricula-chunk"]);
    expect(deadline.answer).not.toMatch(/https?:\/\//iu);

    const unknown = await ask(
      "¿Cuál es la cuota del seguro de viaje intergaláctico?",
    );
    expect(unknown).toEqual({
      status: "not_found",
      answer: null,
      citedChunkIds: [],
    });
  });

  it("does not invent canned facts missing from the cited chunk", () => {
    const decision = decideResponse(
      "¿Cuántas horas dura el curso de especialización en Inteligencia Artificial y Big Data?",
      [
        {
          chunkId: "sin-duracion",
          text: "La duración todavía no está publicada.",
          documentTitle: "Inteligencia Artificial y Big Data",
          section: "Estructura del Curso",
        },
      ],
    );

    expect(JSON.stringify(decision)).not.toContain("600 horas");
  });
});
