/** rh-agent-framework: núcleo para agentes de IA con herramientas, base de conocimiento y confirmación humana. */
export { Agent, FRAMEWORK_RULES, type AgentResult, type ToolRun } from "./agent.ts";
export { ApprovalManager, toPublic, type ConfirmResult, type Proposal } from "./approvals.ts";
export { AgentBlueprint, loadBlueprint } from "./builder.ts";
export { loadAgentConfig, loadEnvFile, parseAgentConfig, type AgentConfig, type KnowledgeConfig } from "./config.ts";
export { HashingEmbedder, KnowledgeBase, OpenAICompatibleEmbedder, chunkDocument, createEmbedder, tokenize, type Chunk, type Embedder, type SearchHit } from "./knowledge.ts";
export { ClaudeProvider, DEFAULT_MODEL, MockProvider, OpenAICompatibleProvider, createProvider, textResponse, toolCallResponse, type LLMProvider } from "./llm/index.ts";
export { AuditLog, redact } from "./logs.ts";
export { ConversationMemory } from "./memory.ts";
export { AgentServer, SessionStore, serve } from "./server.ts";
export { ToolRegistry, objectSchema, tool, validateArguments, type ProposalSpec, type Tool, type ToolKind, type ToolResult } from "./tools.ts";
export type { LLMResponse, Message, ToolCall, ToolDefinition } from "./types.ts";
export type { Connector } from "./connectors/base.ts";
export { MockRecordsConnector } from "./connectors/mock.ts";
