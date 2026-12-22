---
title: 元数据生成
description: Paseo 如何使用 Provider 生成分支名、提交信息和 PR 文本，以及如何配置。
nav: 元数据生成
---

# 元数据生成 {#metadata-generation}

Paseo 会请语言模型替你编写一些简短的文本，省去你自己动手。这与你正在对话的 Agent 无关：它是一次在后台进行的小型单次调用。

Paseo 会生成以下几类元数据：

- **线程名称**：根据你的第一条消息为新建线程生成的 2 到 5 个词的名称。标签页采用三个候选中的第一个，重命名会提供全部三个。
- **工作区标题**：工作区的简短任务式标签，显示在侧边栏中。
- **worktree 分支名**：新建的 worktree 隔离工作区所用分支的 slug。
- **提交信息**：为你要提交的改动生成简洁的提交信息。
- **PR 标题和正文**：创建 PR 时根据 diff 起草。

工作区标题和它的分支名由同一个提示词一起生成，但它们的措辞可以分别配置（见下文）。

## 线程名称 {#thread-names}

自动线程命名会跳过最多 5 个词且不超过 40 个字符的单行消息，标签页保留该行。生成的线程名称只会替换最初的临时标题。

线程和工作区重命名最多使用消息前 1,500 个字符生成建议，一分钟超时包含等待生成槽位的时间。

- 在**自动**模式下，建议会使用收到该消息的线程当前所属 Claude 账号上的 Haiku 模型；其他线程保留首行标题。
- 在**手动**模式下，建议按配置顺序使用所选模型，不限线程所属账号。

每次打开重命名时，主机会检查可复用的建议。**重新生成**会请求新的备选名称；出错后重新打开重命名或选择**重试**时，也会尽量复用最新可用建议。对话框在可用时会显示生成该建议的账号与模型，选择**更改**即可打开元数据生成设置。

随提示词创建的工作区会单独请求标题和 worktree 分支名。在自动模式下，下方候选列表仅限首个线程的账号，并以该线程所选模型作为回退；若未知首个线程，自动模式会跳过该请求。手动模式则使用配置的列表。

后台线程命名仅使用可无工具运行的 Provider（当前为启动命令未附加额外参数的 Claude 账号）。在手动模式下，后台命名在这些账号之间保持配置顺序；若没有可无工具运行的账号，线程将保留临时标题，你仍可在重命名中向已配置模型请求建议。当账号支持精简启动时，Claude 建议会使用更短的系统提示词。

## 如何选择模型 {#how-a-model-is-chosen}

Paseo 有两种模式。**自动** 是默认模式，无需任何配置。**手动** 只使用你选择的模型。

在自动模式下，Paseo 会构建一个有序的候选列表，逐个尝试，直到生成成功，因此慢或不可用的模型会让位给下一个：

1. **内置默认值**，与你已启用的 Provider 的模型进行匹配：
   1. 一个 `haiku` 模型
   2. `gpt-5.4-mini`（低推理）
   3. `minimax-m3`
   4. `nemotron-3-super`
2. 最后的备选：该 Agent 或草稿**当前选中的模型**。

每个默认值按模型 id 或名称匹配，因此第一个提供匹配模型的已启用 Provider 胜出。没有匹配的默认值会被跳过。去除重复项后，生成过程从上到下依次尝试。默认顺序的意图是：对于这些简短任务，优先使用小、快、便宜的模型，最后才退回到你选中的模型。

在手动模式下，Paseo 只按你的顺序尝试你配置的模型。它不会加入内置默认值或当前选中的模型，因此你的提示词和 diff 只会发送给你选择的 Provider。如果所有配置的模型都失败，生成就会失败：不会生成工作区标题和分支名，提交和拉取请求会使用占位文本。请选择适合这些任务的模型。

每次失败都会写入 `$PASEO_HOME/daemon.log`（默认是 `~/.paseo/daemon.log`），包含 Provider、模型和错误。如果手动模型没有生成标题、分支名、提交信息或拉取请求文本，请查看这里。

## 选择模型 {#choose-a-model}

打开 **设置 → Tools & Skills**，找到 **元数据生成**，或在任意重命名对话框中点按建议名称下方的 **更改**。选择 **自动** 或 **手动**。在手动模式下，选择 Paseo 使用的模型。选择模型会替换 `agents.metadataGeneration.providers` 中的第一项，并保留列表的其余部分。切换回自动会清空该列表。

## 配置自定义的回退顺序 {#configure-a-custom-fallback-order}

如果要在手动模式下使用多个模型，请在 `~/.paseo/config.json` 的 `agents.metadataGeneration.providers` 中列出它们。Paseo 按顺序尝试你的条目，不会尝试其他模型。空列表表示自动。

```json
{
  "agents": {
    "metadataGeneration": {
      "providers": [
        { "provider": "claude", "model": "claude-haiku-4-5-20251001", "thinkingOptionId": "low" },
        { "provider": "opencode" }
      ]
    }
  }
}
```

每个条目接受：

- `provider`（必填）：Provider id。内置 id 为 `claude`、`codex`、`copilot`、`opencode` 和 `pi`；自定义 Provider 使用你为它指定的 id。
- `model`（可选）：特定的模型 id。省略时使用该 Provider 的默认模型。
- `thinkingOptionId`（可选）：支持推理/思考级别的模型所用的级别。如果该值对该模型无效，则使用模型的默认值。

设置界面只替换第一项，并保留自定义列表的其余部分。直接编辑文件后，请重启 daemon。

## 按项目设置指令 {#per-project-instructions}

你可以在仓库根目录的 `paseo.json` 文件中，按仓库调整每类元数据的措辞。Paseo 从基础分支已提交的版本中读取它，方式与读取 worktree 配置相同。

```json
{
  "metadataGeneration": {
    "title": { "instructions": "Keep titles to a few words, no leading verb." },
    "branchName": { "instructions": "Use the format <type>/<scope>-<short-desc>." },
    "commitMessage": { "instructions": "Follow Conventional Commits." },
    "pullRequest": { "instructions": "Include a Testing section in the body." }
  }
}
```

每个键都是可选的；只有你设置的键会受影响。你的指令会**替换**该类元数据的默认风格，而不是追加到默认风格之后，因此你的措辞永远不会与 Paseo 的默认值冲突。功能性要求（要生成什么以及输出格式）始终适用，不能被覆盖。
