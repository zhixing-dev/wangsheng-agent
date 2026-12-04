/**
 * LLM 客户端：OpenAI 兼容的流式调用。
 * 换模型只改 .env 里的 LLM_BASE_URL / LLM_MODEL，不动业务代码。
 */

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmCallOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** 流结束时回调真实 token 用量（DeepSeek/OpenAI 兼容接口在最后一个 chunk 里给） */
  onUsage?: (usage: { prompt: number; completion: number }) => void;
}

function readConfig() {
  const apiKey = process.env.LLM_API_KEY;
  if (!apiKey) throw new Error("LLM_API_KEY 未配置，请在 .env.local 里填写");
  const baseUrl = (process.env.LLM_BASE_URL ?? "https://api.deepseek.com").replace(/\/+$/, "");
  const model = process.env.LLM_MODEL ?? "deepseek-chat";
  return { apiKey, baseUrl, model };
}

/** 流式生成，按增量文本 yield。 */
export async function* streamChat(
  messages: ChatMessage[],
  options: LlmCallOptions = {},
): AsyncGenerator<string, void, unknown> {
  const { apiKey, baseUrl, model } = readConfig();

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: options.model ?? model,
      messages,
      temperature: options.temperature ?? 0.9,
      max_tokens: options.maxTokens ?? 300,
      stream: true,
      // 让服务端在最后一个 chunk 附带真实用量，成本统计靠它
      stream_options: { include_usage: true },
    }),
    signal: options.signal,
  });

  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => "");
    throw new Error(`模型调用失败 ${res.status}：${detail.slice(0, 300)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === "[DONE]") return;
      try {
        const json = JSON.parse(payload) as {
          choices?: { delta?: { content?: string } }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        if (json.usage && options.onUsage) {
          options.onUsage({
            prompt: json.usage.prompt_tokens ?? 0,
            completion: json.usage.completion_tokens ?? 0,
          });
        }
        const delta = json.choices?.[0]?.delta?.content;
        if (delta) yield delta;
      } catch {
        // 空行 / 心跳，忽略
      }
    }
  }
}

/** 非流式生成。评测、裁判、状态判断这类场景用它。 */
export async function complete(
  messages: ChatMessage[],
  options: LlmCallOptions = {},
): Promise<string> {
  const { apiKey, baseUrl, model } = readConfig();

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: options.model ?? model,
      messages,
      temperature: options.temperature ?? 0.3,
      max_tokens: options.maxTokens ?? 500,
      stream: false,
    }),
    signal: options.signal,
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`模型调用失败 ${res.status}：${detail.slice(0, 300)}`);
  }

  const json = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  return json.choices?.[0]?.message?.content ?? "";
}
