---
title: Metadata generation
description: How Vorteo uses providers to generate branch names, commit messages, and pull request text, and how to configure them.
nav: Metadata generation
order: 42
category: Configuration
---

# Metadata generation

Vorteo asks a language model to write short pieces of text for you so you don't have to. This is separate from the agent you're talking to: it's a small, one-shot call made in the background.

Vorteo generates these kinds of metadata:

- **Thread names** — a 2 to 5 word name for a thread you start, made from your first message. Its tab takes the first of three names; Rename offers all three. A workspace with no name and no other thread, such as a new empty workspace, takes the same name.
- **Workspace titles** — a short, task-shaped label for a workspace created together with its first prompt, shown in the sidebar.
- **Worktree branch names** — a slug for a new worktree-isolated workspace's branch.
- **Commit messages** — a concise message for the changes you're committing.
- **Pull request title and body** — drafted from the diff when you open a PR.

A workspace title and its branch name are produced together from the same prompt, but you configure their wording independently (see below).

## Thread names

A single-line message of at most five words and 40 characters is already the tab's name, so it makes no call. It does not name the workspace: a message like "continue" would replace the folder or branch name, so the workspace keeps that until you rename it. A name you or an agent chose is never replaced, and a later thread never renames its workspace. A naming call that takes longer than a minute is cancelled.

Naming sends only the opening 1,500 characters of your first message, and only to an account that may read it:

- In **Automatic** mode, the thread's own Claude account names it with that account's Haiku model. No other account sees the message. A thread on Codex or another provider keeps its first-line title.
- In **Manual** mode, only your configured models are used, in your order.

The Rename dialogs follow the same rule through the account of the thread that received the first message. Under the suggested names, Rename says which account and model wrote them; **Change** opens this setting. In Automatic mode, a workspace created together with its first thread gets its title and branch name from that thread's own account too: the list below, limited to that account. A workspace created with a first message but no thread keeps its first-line title and branch name.

On a Claude account the naming call runs without tools, project instructions or Claude Code's own system prompt. Measured with Haiku, it reads about 850 input tokens for a short message and about 1,250 for a 1,000-character one; Haiku also spends a few hundred output tokens reasoning before it answers.

## How a model is chosen

Vorteo has two modes. **Automatic** is the default and needs no configuration. **Manual** uses only the models you choose.

In Automatic mode, Vorteo builds an ordered list of candidates and tries each one until a generation succeeds, so a slow or unavailable model falls through to the next:

1. **Built-in defaults**, matched against the models of the providers you have enabled:
   1. a `haiku` model
   2. `gpt-5.4-mini` (low reasoning)
   3. `minimax-m3`
   4. `nemotron-3-super`
2. **The model currently selected** for that agent or draft, as a last resort.

Each default is a match on the model id or name, so the first enabled provider that ships a matching model wins. Defaults with no match are skipped. Duplicates are removed, then generation tries the list top to bottom. The default order prefers small, fast, cheap models for these short tasks before falling back to whatever you have selected.

In Manual mode, Vorteo tries only your configured models, in your order. It never adds the built-in defaults or the selected model, so your prompts and diffs only go to providers you chose. If every configured model fails, generation fails: workspace titles and branch names are not generated, and commits and pull requests get placeholder text. Pick a model that works for these tasks.

Every failure is written to `$PASEO_HOME/daemon.log` (`~/.paseo/daemon.log` by default) with the provider, the model and the error. Look there when a manual model doesn't produce titles, branch names, commit messages or pull request text.

## Choose a model

Open **Settings → Agents** and find **Metadata generation**, or press **Change** under the suggested names in any Rename dialog. Select **Automatic** or **Manual**. In Manual mode, pick the model Vorteo uses. Choosing a model replaces the first entry in `agents.metadataGeneration.providers` and preserves the rest of the list. Switching back to Automatic clears the list.

## Configure a custom fallback order

To use more than one model in Manual mode, list them in `agents.metadataGeneration.providers` in `~/.paseo/config.json`. Vorteo tries your entries in order and nothing else. An empty list means Automatic.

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

Each entry accepts:

- `provider` (required) — the provider id. Built-in ids are `claude`, `codex`, `copilot`, `opencode`, and `pi`; custom providers use the id you gave them.
- `model` (optional) — a specific model id. Omit it to use that provider's default model.
- `thinkingOptionId` (optional) — a reasoning/thinking level for models that support one. Falls back to the model's default if the value isn't valid for that model.

The Settings screen replaces only the first entry and preserves the rest of a custom list. Restart the daemon after editing the file directly.

## Per-project instructions

You can steer the wording of each kind of metadata per repository with a `paseo.json` file at your repo root. Vorteo reads it from the committed version of the base branch, the same way it reads worktree config.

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

Each key is optional; only the ones you set are affected. Your instructions **replace** the default style for that metadata type — they are not appended to it — so your wording never competes with Vorteo's defaults. The functional requirements (what to produce and the output format) always apply and cannot be overridden.
