import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { GoogleGenAI } from "@google/genai";
import { NextRequest } from "next/server";

function getProvider(model: string): "anthropic" | "openai" | "gemini" {
  if (model.startsWith("gpt") || model.startsWith("o1") || model.startsWith("o3")) return "openai";
  if (model.startsWith("gemini")) return "gemini";
  return "anthropic";
}

export async function POST(req: NextRequest) {
  const { messages, model, system, maxTokens } = await req.json();
  const provider = getProvider(model);
  const encoder = new TextEncoder();

  if (provider === "anthropic") {
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    const stream = await client.messages.stream({
      model,
      max_tokens: maxTokens || 2048,
      system: system || "You are a helpful assistant.",
      messages,
    });

    return new Response(
      new ReadableStream({
        async start(controller) {
          for await (const chunk of stream) {
            if (chunk.type === "content_block_delta" && chunk.delta.type === "text_delta") {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ text: chunk.delta.text })}\n\n`));
            }
          }
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      }),
      { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" } }
    );
  }

  if (provider === "openai") {
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const stream = await client.chat.completions.create({
      model,
      max_tokens: maxTokens || 2048,
      stream: true,
      messages: [
        { role: "system", content: system || "You are a helpful assistant." },
        ...messages,
      ],
    });

    return new Response(
      new ReadableStream({
        async start(controller) {
          for await (const chunk of stream) {
            const text = chunk.choices[0]?.delta?.content ?? "";
            if (text) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ text })}\n\n`));
          }
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      }),
      { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" } }
    );
  }

  // Gemini
  const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const geminiMessages = messages.map((m: { role: string; content: string }) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));

  const result = await client.models.generateContentStream({
    model,
    config: { systemInstruction: system || "You are a helpful assistant.", maxOutputTokens: maxTokens || 2048 },
    contents: geminiMessages,
  });

  return new Response(
    new ReadableStream({
      async start(controller) {
        for await (const chunk of result) {
          const text = chunk.text ?? "";
          if (text) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ text })}\n\n`));
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" } }
  );
}
