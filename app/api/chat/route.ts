import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { GoogleGenAI } from "@google/genai";
import { NextRequest } from "next/server";

export const maxDuration = 60;

// Raise the body-size limit for this route to 20 MB
export const config = {
  api: { bodyParser: { sizeLimit: "20mb" } },
};

export interface Attachment {
  name: string;
  mimeType: string;
  data: string; // base64 for images/pdf, plain text for text files
  kind: "image" | "pdf" | "text";
}

interface RawMessage {
  role: string;
  content: string;
  attachments?: Attachment[];
}

function getProvider(model: string): "anthropic" | "openai" | "gemini" {
  if (model.startsWith("gpt") || model.startsWith("o1") || model.startsWith("o3")) return "openai";
  if (model.startsWith("gemini")) return "gemini";
  return "anthropic";
}

// Build Anthropic content blocks for a message
function toAnthropicContent(msg: RawMessage): Anthropic.MessageParam {
  const blocks: Anthropic.ContentBlockParam[] = [];

  for (const att of msg.attachments ?? []) {
    if (att.kind === "image") {
      blocks.push({
        type: "image",
        source: { type: "base64", media_type: att.mimeType as "image/jpeg" | "image/png" | "image/gif" | "image/webp", data: att.data },
      });
    } else if (att.kind === "pdf") {
      blocks.push({
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: att.data },
      } as unknown as Anthropic.ContentBlockParam);
    } else {
      blocks.push({ type: "text", text: `[File: ${att.name}]\n${att.data}` });
    }
  }

  if (msg.content) blocks.push({ type: "text", text: msg.content });

  return {
    role: msg.role as "user" | "assistant",
    content: blocks.length === 1 && blocks[0].type === "text" ? msg.content : blocks,
  };
}

// Build OpenAI content for a message
function toOpenAIContent(msg: RawMessage): OpenAI.Chat.ChatCompletionMessageParam {
  const hasAttachments = (msg.attachments ?? []).length > 0;

  if (msg.role === "assistant" || !hasAttachments) {
    return { role: msg.role as "user" | "assistant", content: msg.content };
  }

  const parts: OpenAI.Chat.ChatCompletionContentPart[] = [];
  for (const att of msg.attachments ?? []) {
    if (att.kind === "image") {
      parts.push({ type: "image_url", image_url: { url: `data:${att.mimeType};base64,${att.data}` } });
    } else {
      parts.push({ type: "text", text: `[File: ${att.name}]\n${att.data}` });
    }
  }
  if (msg.content) parts.push({ type: "text", text: msg.content });

  return { role: "user", content: parts };
}

export async function POST(req: NextRequest) {
  const { messages, model, system, maxTokens } = await req.json() as { messages: RawMessage[]; model: string; system: string; maxTokens: number };
  const provider = getProvider(model);
  const encoder = new TextEncoder();

  if (provider === "anthropic") {
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    const stream = await client.messages.stream({
      model,
      max_tokens: maxTokens || 2048,
      system: system || "You are a helpful assistant.",
      messages: messages.map(toAnthropicContent),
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
        ...messages.map(toOpenAIContent),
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
  const geminiContents = messages.map((m) => {
    const parts: { text?: string; inlineData?: { mimeType: string; data: string } }[] = [];
    for (const att of m.attachments ?? []) {
      if (att.kind === "image") {
        parts.push({ inlineData: { mimeType: att.mimeType, data: att.data } });
      } else {
        parts.push({ text: `[File: ${att.name}]\n${att.data}` });
      }
    }
    if (m.content) parts.push({ text: m.content });
    return { role: m.role === "assistant" ? "model" : "user", parts };
  });

  const result = await client.models.generateContentStream({
    model,
    config: { systemInstruction: system || "You are a helpful assistant.", maxOutputTokens: maxTokens || 2048 },
    contents: geminiContents,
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
