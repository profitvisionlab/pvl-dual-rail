# 技術堆疊

[主規範](../AGENTS.md)

## 用途

技術堆疊：零執行期依賴的 Node.js（ESM）函式庫

## 適用範圍

本 repo 的執行環境、依賴與供應商 adapter。

## 正本

| 項目 | 正本 |
| --- | --- |
| 版本、exports、scripts、Node 版本 | [`package.json`](../package.json)（`engines.node: >=20`，`type: module`） |
| CI 的 Node 版本 | [`ci.yml`](../.github/workflows/ci.yml)（matrix：20、22） |
| 環境變數 | [`.env.example`](../.env.example)（不提交真實金鑰） |
| 版本變更 | [`CHANGELOG.md`](../CHANGELOG.md) |
| 授權 | [`LICENSE`](../LICENSE)（MIT） |

## 現行堆疊

- **語言**：Node.js `.mjs`，ESM only，沒有 build step（主規範手寫區）。
- **依賴**：零執行期依賴（主規範手寫區），package.json 沒有 dependencies，也沒有 lockfile。
- **入口**：`src/index.mjs`；另外匯出 `./policy`（`src/policy.mjs`）、`./router`（`src/router.mjs`）。
- **公開資料**：`src/adapters/anthropic.mjs` 直連 Messages。獨立呼叫 `openai.mjs` 走 Responses，格式轉換放在 `responses.mjs`。
- **Enterprise 軌**：Vertex AI Gemini（`src/adapters/enterprise.mjs`）；`ENTERPRISE_ADAPTER=mock` 供離線驗證。
- **輔助**：`.claude/` 有 graft hooks 與 skill，`.mcp.json` 設定 graft MCP。

## 限制

- 不發佈到 npm registry，使用端直接取原始碼；`package.json` 設 `private: true` 防止誤發，以後要公開發佈再由維護者決定（維護者 2027-01-01 決定）。
- 新增執行期依賴需要充分理由（主規範手寫區）。
- 公開模型、層級及端點統一由 `src/models.mjs` 管理，站點無法覆寫或另設備援。
- 公開路由政策變更應在 CHANGELOG 寫明理由（主規範手寫區）。

## 待 Ben 確認

目前沒有。
