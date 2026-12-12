/**
 * テスト用の偽の Claude クライアントと、SDK と同じ型のエラーを作る道具
 * ネットワークには出ず、決めた順に応答を返す（または例外を投げる）
 */

import Anthropic from "@anthropic-ai/sdk";
import type { ClaudeClient, ClaudeRequest } from "../../src/summarize.ts";

/** 応答の本文、投げる例外、または content をそのまま返す指定 */
export type FakeReply = string | Error | { content: { type: string; text?: string }[] };

/** HTTP ステータスに合った SDK のエラー（RateLimitError など）を作る */
export function apiError(status: number, message: string): Error {
  return Anthropic.APIError.generate(status, { type: "error", error: { type: "api_error", message } }, undefined, new Headers());
}

/** 接続エラー（APIConnectionError）を作る */
export function connectionError(): Error {
  return new Anthropic.APIConnectionError({ message: "Connection error." });
}

/** 呼ばれるたびに replies を先頭から1つずつ使う偽のクライアントと、送られた内容の記録を返す */
export function fakeClient(replies: FakeReply[]): { client: ClaudeClient; calls: ClaudeRequest[] } {
  const queue = [...replies];
  const calls: ClaudeRequest[] = [];
  const client: ClaudeClient = {
    messages: {
      async create(params) {
        calls.push(params);
        const reply = queue.shift();
        if (reply === undefined) throw new Error("テストで用意した応答を使い切りました");
        if (reply instanceof Error) throw reply;
        if (typeof reply === "string") return { content: [{ type: "text", text: reply }] };
        return reply;
      },
    },
  };
  return { client, calls };
}

/** ソース名ごとに応答を決めた偽のクライアント（プロンプトからソースを読み取る） */
export function fakeClientBySource(replies: Record<string, FakeReply[]>): { client: ClaudeClient; calls: ClaudeRequest[] } {
  const queues = new Map(Object.entries(replies).map(([k, v]) => [k, [...v]]));
  const calls: ClaudeRequest[] = [];
  const client: ClaudeClient = {
    messages: {
      async create(params) {
        calls.push(params);
        const prompt = params.messages[0]!.content;
        const source = prompt.startsWith("以下のGitHub Trending") ? "GitHub Trending" : prompt.split("「")[1]!.split("」")[0]!;
        const reply = queues.get(source)?.shift();
        if (reply === undefined) throw new Error(`テストで ${source} の応答を用意していません`);
        if (reply instanceof Error) throw reply;
        if (typeof reply === "string") return { content: [{ type: "text", text: reply }] };
        return reply;
      },
    },
  };
  return { client, calls };
}

/** 待たずに待ち時間（秒）だけを記録する sleep */
export function fakeSleep(): { sleep: (seconds: number) => Promise<void>; waits: number[] } {
  const waits: number[] = [];
  return {
    sleep: async (seconds) => {
      waits.push(seconds);
    },
    waits,
  };
}
