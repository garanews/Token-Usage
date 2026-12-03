import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCodexSession } from "../../src/adapters/codex.js";

describe("parseCodexSession", () => {
  it("places turns with numeric task_started seconds on their actual calendar day", () => {
    const startedAt = "2026-12-03T13:21:24.000Z";
    const lines = [
      {
        timestamp: startedAt,
        type: "session_meta",
        payload: { id: "codex-december", timestamp: startedAt, cwd: "/project" }
      },
      {
        timestamp: startedAt,
        type: "event_msg",
        payload: { type: "task_started", turn_id: "turn-1", started_at: 1796304084 }
      },
      {
        timestamp: "2026-12-03T13:21:25.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Check the usage dashboard." }]
        }
      },
      {
        timestamp: "2026-12-03T13:21:26.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { input_tokens: 90, output_tokens: 10, total_tokens: 100 },
            total_token_usage: { input_tokens: 90, output_tokens: 10, total_tokens: 100 }
          }
        }
      }
    ].map((row) => JSON.stringify(row)).join("\n");

    const result = parseCodexSession(lines, "/sessions/december.jsonl");

    expect(result.turns).toHaveLength(1);
    expect(result.turns[0].timestamp).toBe(startedAt);
    expect(result.turns[0].metrics).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "total", value: 100, quality: "exact" })
    ]));
  });

  it("pairs a prompt with visible replies and authoritative last-turn usage", async () => {
    const sourcePath = resolve("tests/fixtures/codex-session.jsonl");
    const content = await readFile(sourcePath, "utf8");
    const result = parseCodexSession(content, sourcePath);

    expect(result.session.sourceSessionId).toBe("codex-session-1");
    expect(result.session.project).toBe("/Users/dev/project");
    expect(result.turns).toHaveLength(1);
    expect(result.turns[0]).toMatchObject({
      sourceTurnId: "turn-1",
      prompt: "Refactor the parser.",
      response: "I am checking the parser.\n\nThe parser is now refactored.",
      model: "gpt-5",
      provider: "openai"
    });
    expect(result.turns[0].metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "request_input", value: 1200, quality: "exact" }),
        expect.objectContaining({ kind: "cached_input", value: 800, quality: "exact" }),
        expect.objectContaining({ kind: "output", value: 240, quality: "exact" }),
        expect.objectContaining({ kind: "reasoning_output", value: 60, quality: "exact" }),
        expect.objectContaining({ kind: "total", value: 1440, quality: "exact" })
      ])
    );
  });

  it("parses newer task_started + response_item sessions without user_message, strips injected XML context, and sums distinct step token_count events", () => {
    const lines = [
      JSON.stringify({
        timestamp: "2026-10-20T08:00:00.000Z",
        type: "session_meta",
        payload: {
          id: "codex-modern-1",
          timestamp: "2026-10-20T08:00:00.000Z",
          cwd: "/Users/dev/Documents/TradFi",
          source: "vscode",
          model_provider: "openai"
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:00:01.000Z",
        type: "event_msg",
        payload: {
          type: "task_started",
          turn_id: "turn-modern-1",
          started_at: "2026-10-20T08:00:01.000Z"
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:00:01.100Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [
            { type: "input_text", text: "<recommended_plugins>\nplugin list\n</recommended_plugins>" },
            { type: "input_text", text: "<environment_context>\n  <cwd>/Users/dev/Documents/TradFi</cwd>\n</environment_context>" }
          ]
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:00:01.200Z",
        type: "turn_context",
        payload: {
          turn_id: "turn-modern-1",
          model: "gpt-5.6-sol",
          cwd: "/Users/dev/Documents/TradFi"
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:00:01.300Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [
            { type: "input_text", text: "Audit the TradFi orderbook service." },
            { type: "input_text", text: "<skill>\n<name>audit</name>\ninjected skill body\n</skill>" }
          ]
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:00:02.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          phase: "commentary",
          content: [{ type: "output_text", text: "Inspecting orderbook handlers." }]
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:00:02.100Z",
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          name: "exec_command",
          call_id: "call-1"
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:00:03.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 10000,
              cached_input_tokens: 8000,
              output_tokens: 200,
              reasoning_output_tokens: 50,
              total_tokens: 10200
            },
            total_token_usage: {
              input_tokens: 10000,
              cached_input_tokens: 8000,
              output_tokens: 200,
              reasoning_output_tokens: 50,
              total_tokens: 10200
            }
          }
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:00:04.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          phase: "final_answer",
          content: [{ type: "output_text", text: "Audit complete: no race conditions found." }]
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:00:04.500Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 12000,
              cached_input_tokens: 10000,
              output_tokens: 400,
              reasoning_output_tokens: 100,
              total_tokens: 12400
            },
            total_token_usage: {
              input_tokens: 22000,
              cached_input_tokens: 18000,
              output_tokens: 600,
              reasoning_output_tokens: 150,
              total_tokens: 22600
            }
          }
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:00:05.000Z",
        type: "event_msg",
        payload: { type: "task_complete", turn_id: "turn-modern-1" }
      }),
      // Turn 2 starts with a duplicate pre-call token_count snapshot from Turn 1 + hybrid response_item & user_message
      JSON.stringify({
        timestamp: "2026-10-20T08:01:00.000Z",
        type: "event_msg",
        payload: { type: "task_started", turn_id: "turn-modern-2" }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:01:00.100Z",
        type: "turn_context",
        payload: {
          turn_id: "turn-modern-2",
          model: "gpt-5.6-sol",
          cwd: "/Users/dev/Documents/TradFi"
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:01:00.200Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Write unit tests." }]
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:01:00.250Z",
        type: "event_msg",
        payload: { type: "user_message", message: "Write unit tests." }
      }),
      // Duplicate snapshot repeating Turn 1's cumulative total_token_usage — must NOT be added to Turn 2
      JSON.stringify({
        timestamp: "2026-10-20T08:01:00.300Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 12000,
              cached_input_tokens: 10000,
              output_tokens: 400,
              reasoning_output_tokens: 100,
              total_tokens: 12400
            },
            total_token_usage: {
              input_tokens: 22000,
              cached_input_tokens: 18000,
              output_tokens: 600,
              reasoning_output_tokens: 150,
              total_tokens: 22600
            }
          }
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:01:02.000Z",
        type: "event_msg",
        payload: { type: "agent_message", message: "Added tests.", phase: "final_answer" }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:01:02.100Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          phase: "final_answer",
          content: [{ type: "output_text", text: "Added tests." }]
        }
      }),
      JSON.stringify({
        timestamp: "2026-10-20T08:01:02.500Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 15000,
              cached_input_tokens: 12000,
              output_tokens: 300,
              reasoning_output_tokens: 40,
              total_tokens: 15300
            },
            total_token_usage: {
              input_tokens: 37000,
              cached_input_tokens: 30000,
              output_tokens: 900,
              reasoning_output_tokens: 190,
              total_tokens: 37900
            }
          }
        }
      })
    ].join("\n");

    const result = parseCodexSession(lines, "/Users/dev/.codex/sessions/2026/10/20/rollout-tradfi.jsonl");

    expect(result.session).toMatchObject({
      sourceSessionId: "codex-modern-1",
      project: "/Users/dev/Documents/TradFi",
      title: "Audit the TradFi orderbook service."
    });
    expect(result.turns).toHaveLength(2);
    expect(result.turns[0]).toMatchObject({
      sourceTurnId: "turn-modern-1",
      executionScope: "main",
      model: "gpt-5.6-sol",
      project: "/Users/dev/Documents/TradFi",
      prompt: "Audit the TradFi orderbook service.",
      response: "Inspecting orderbook handlers.\n\nAudit complete: no race conditions found.",
      toolEventCount: 1
    });
    expect(result.turns[0].metrics).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "request_input", value: 22000, quality: "exact" }),
      expect.objectContaining({ kind: "cached_input", value: 18000, quality: "exact" }),
      expect.objectContaining({ kind: "output", value: 600, quality: "exact" }),
      expect.objectContaining({ kind: "reasoning_output", value: 150, quality: "exact" }),
      expect.objectContaining({ kind: "total", value: 22600, quality: "exact" })
    ]));

    expect(result.turns[1]).toMatchObject({
      sourceTurnId: "turn-modern-2",
      prompt: "Write unit tests.",
      response: "Added tests."
    });
    expect(result.turns[1].metrics).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "request_input", value: 15000, quality: "exact" }),
      expect.objectContaining({ kind: "output", value: 300, quality: "exact" }),
      expect.objectContaining({ kind: "total", value: 15300, quality: "exact" })
    ]));
  });

  it("classifies Codex subagent rollouts with agent_message delegated prompts and updates in-turn turn_context model", () => {
    const lines = [
      JSON.stringify({
        timestamp: "2026-07-22T11:27:58.000Z",
        type: "session_meta",
        payload: {
          id: "codex-subagent-1",
          cwd: null,
          source: { subagent: { thread_spawn: { parent_thread_id: "parent-1", depth: 1 } } },
          model_provider: "openai"
        }
      }),
      JSON.stringify({
        timestamp: "2026-07-22T11:27:59.000Z",
        type: "event_msg",
        payload: { type: "task_started", turn_id: "sub-turn-1" }
      }),
      JSON.stringify({
        timestamp: "2026-07-22T11:27:59.500Z",
        type: "turn_context",
        payload: {
          turn_id: "sub-turn-1",
          model: "gpt-5.6-sol",
          cwd: "/Users/dev/Documents/Experiment/CodexPM"
        }
      }),
      JSON.stringify({
        timestamp: "2026-07-22T11:28:00.000Z",
        type: "response_item",
        payload: {
          type: "agent_message",
          content: [{ type: "input_text", text: "Analyze chunk 01 of CodexPM." }]
        }
      }),
      JSON.stringify({
        timestamp: "2026-07-22T11:28:05.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          phase: "final_answer",
          content: [{ type: "output_text", text: "Chunk 01 analyzed." }]
        }
      }),
      JSON.stringify({
        timestamp: "2026-07-22T11:28:05.100Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 5000,
              cached_input_tokens: 2000,
              output_tokens: 150,
              reasoning_output_tokens: 30,
              total_tokens: 5150
            }
          }
        }
      })
    ].join("\n");

    const result = parseCodexSession(lines, "/Users/dev/.codex/sessions/subagent.jsonl");

    expect(result.session.project).toBe("/Users/dev/Documents/Experiment/CodexPM");
    expect(result.turns).toHaveLength(1);
    expect(result.turns[0]).toMatchObject({
      executionScope: "subagent",
      model: "gpt-5.6-sol",
      project: "/Users/dev/Documents/Experiment/CodexPM",
      prompt: "Analyze chunk 01 of CodexPM.",
      response: "Chunk 01 analyzed."
    });
  });

  it("keeps the child session ID and skips copied pre-fork parent turns in forked rollouts", () => {
    const lines = [
      JSON.stringify({
        timestamp: "2026-07-23T09:54:44.670Z",
        type: "session_meta",
        payload: {
          id: "019f8e66-1cd4-7160-87b7-8846d52d2e6a",
          forked_from_id: "019f886e-f21a-7790-927e-1a8524614f37",
          timestamp: "2026-07-23T09:54:44.591Z",
          cwd: "/Users/dev/Documents/Personal/Token-Usage",
          model_provider: "openai",
          source: {
            subagent: {
              thread_spawn: {
                parent_thread_id: "019f886e-f21a-7790-927e-1a8524614f37",
                depth: 1,
                agent_nickname: "Newton"
              }
            }
          }
        }
      }),
      // Embedded copied parent session_meta and copied parent turn — must not overwrite sessionId or double-count tokens
      JSON.stringify({
        timestamp: "2026-07-23T09:54:44.670Z",
        type: "session_meta",
        payload: {
          id: "019f886e-f21a-7790-927e-1a8524614f37",
          timestamp: "2026-07-22T06:06:40.183Z",
          cwd: "/Users/dev/Documents/Personal/Token-Usage",
          model_provider: "openai",
          source: "cli"
        }
      }),
      JSON.stringify({
        timestamp: "2026-07-23T09:54:44.670Z",
        type: "event_msg",
        payload: {
          type: "task_started",
          turn_id: "019f8870-ca8a-7a60-a615-fcad61072a4d",
          started_at: 1784700521
        }
      }),
      JSON.stringify({
        timestamp: "2026-07-23T09:54:44.671Z",
        type: "turn_context",
        payload: {
          turn_id: "019f8870-ca8a-7a60-a615-fcad61072a4d",
          model: "gpt-5.6-sol",
          cwd: "/Users/dev/Documents/Personal/Token-Usage"
        }
      }),
      JSON.stringify({
        timestamp: "2026-07-23T09:54:44.671Z",
        type: "event_msg",
        payload: { type: "user_message", message: "Copied parent prompt that must be skipped." }
      }),
      JSON.stringify({
        timestamp: "2026-07-23T09:54:44.694Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 170000,
              cached_input_tokens: 150000,
              output_tokens: 8808,
              reasoning_output_tokens: 2000,
              total_tokens: 178808
            },
            total_token_usage: {
              input_tokens: 100000000,
              cached_input_tokens: 90000000,
              output_tokens: 3503638,
              reasoning_output_tokens: 1000000,
              total_tokens: 103503638
            }
          }
        }
      }),
      // Child subagent's own turn (UUIDv7 >= child sessionId)
      JSON.stringify({
        timestamp: "2026-07-23T09:54:44.703Z",
        type: "event_msg",
        payload: {
          type: "task_started",
          turn_id: "019f8e66-1d5d-7f91-b910-21a7358cc8b9",
          started_at: 1784800484
        }
      }),
      JSON.stringify({
        timestamp: "2026-07-23T09:54:46.363Z",
        type: "turn_context",
        payload: {
          turn_id: "019f8e66-1d5d-7f91-b910-21a7358cc8b9",
          model: "gpt-5.6-sol",
          cwd: "/Users/dev/Documents/Personal/Token-Usage"
        }
      }),
      JSON.stringify({
        timestamp: "2026-07-23T09:54:46.368Z",
        type: "response_item",
        payload: {
          type: "agent_message",
          content: [{ type: "input_text", text: "Build the forecast engine module." }]
        }
      }),
      // Duplicate pre-turn snapshot repeating parent's final cumulative total — must also be skipped
      JSON.stringify({
        timestamp: "2026-07-23T09:54:46.500Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 170000,
              cached_input_tokens: 150000,
              output_tokens: 8808,
              reasoning_output_tokens: 2000,
              total_tokens: 178808
            },
            total_token_usage: {
              input_tokens: 100000000,
              cached_input_tokens: 90000000,
              output_tokens: 3503638,
              reasoning_output_tokens: 1000000,
              total_tokens: 103503638
            }
          }
        }
      }),
      JSON.stringify({
        timestamp: "2026-07-23T09:54:53.136Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 32000,
              cached_input_tokens: 28000,
              output_tokens: 1598,
              reasoning_output_tokens: 400,
              total_tokens: 33598
            },
            total_token_usage: {
              input_tokens: 100032000,
              cached_input_tokens: 90028000,
              output_tokens: 3505236,
              reasoning_output_tokens: 1000400,
              total_tokens: 103537236
            }
          }
        }
      }),
      JSON.stringify({
        timestamp: "2026-07-23T09:57:45.756Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          phase: "final_answer",
          content: [{ type: "output_text", text: "Forecast engine implemented." }]
        }
      })
    ].join("\n");

    const result = parseCodexSession(
      lines,
      "/Users/dev/.codex/sessions/2026/07/23/rollout-019f8e66-1cd4-7160-87b7-8846d52d2e6a.jsonl"
    );

    expect(result.session).toMatchObject({
      sourceSessionId: "019f8e66-1cd4-7160-87b7-8846d52d2e6a",
      project: "/Users/dev/Documents/Personal/Token-Usage",
      title: "Build the forecast engine module."
    });
    expect(result.turns).toHaveLength(1);
    expect(result.turns[0]).toMatchObject({
      id: "codex:019f8e66-1cd4-7160-87b7-8846d52d2e6a:019f8e66-1d5d-7f91-b910-21a7358cc8b9",
      sourceSessionId: "019f8e66-1cd4-7160-87b7-8846d52d2e6a",
      sourceTurnId: "019f8e66-1d5d-7f91-b910-21a7358cc8b9",
      executionScope: "subagent",
      model: "gpt-5.6-sol",
      prompt: "Build the forecast engine module.",
      response: "Forecast engine implemented."
    });
    expect(result.turns[0].metrics).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "request_input", value: 32000, quality: "exact" }),
      expect.objectContaining({ kind: "output", value: 1598, quality: "exact" }),
      expect.objectContaining({ kind: "total", value: 33598, quality: "exact" })
    ]));
  });
});

