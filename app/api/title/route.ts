import Anthropic from "@anthropic-ai/sdk";
import { NextRequest } from "next/server";

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

export async function POST(req: NextRequest) {
  const { messages } = await req.json();

  const response = await client.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 20,
    system:
      "Generate a concise 3-6 word title that captures the topic of this conversation. Reply with only the title, no punctuation, no quotes.",
    messages: [
      {
        role: "user",
        content: `Conversation:\n${messages
          .slice(0, 6)
          .map((m: { role: string; content: string }) => `${m.role}: ${m.content.slice(0, 200)}`)
          .join("\n")}\n\nTitle:`,
      },
    ],
  });

  const title = (response.content[0] as { text: string }).text.trim();
  return Response.json({ title });
}
