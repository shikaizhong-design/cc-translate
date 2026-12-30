# cc-translate

[![test](https://github.com/shikaizhong-design/cc-translate/actions/workflows/test.yml/badge.svg)](https://github.com/shikaizhong-design/cc-translate/actions/workflows/test.yml)
[![release](https://img.shields.io/github/v/release/shikaizhong-design/cc-translate)](https://github.com/shikaizhong-design/cc-translate/releases)
[![license](https://img.shields.io/github/license/shikaizhong-design/cc-translate)](LICENSE)

> **这是 [jzx05/cc-translate](https://github.com/jzx05/cc-translate) v0.3.2 的 fork**，在上游之上打了四个补丁：
>
> 1. **抗指令劫持**。小型翻译模型有时会把原文里的指令当真执行而不是翻译——prompt 以「只回答数字」结尾时，翻译器直接输出了 `391` 而不是译文。现在原文用 `<text>` 标签包裹，并在两个方向上都带 few-shot 示例对；我们复现的十个失败用例全部翻译正确。
> 2. **低中文占比放行**。中文占比低于 15% 的文本原样发送不翻译。中英混排文档——比如英文任务卡里原文引用中文证据——不再被往返改写。
> 3. **翻得更准**。翻译器能看到最近几条对话，短回复和代词不再靠猜；路径、URL、`代码`、`[Image #1]` 标记和引号里的界面文字必须原样返回；模型如果没有翻译、而是在评论原文，结果不会发出去。
> 4. **外部开关文件**。`~/.config/cc-translate/enabled.json`（`{"enabled": false}`）优先于 `/translate on|off` 和配置默认值，最多每两秒重读一次，运行中的会话无需重启即可热切换。Orca 的状态栏开关插件配套在 [`orca-toggle/`](orca-toggle/)。
>
> 其余部分与上游一致；上游署名与许可证不变。

[English](README.md) · **简体中文** · [한국어](README.ko.md)

**用母语使用 [Claude Code](https://code.claude.com)，Claude 用英文工作。**

cc-translate 是一个 Claude Code 插件。你用中文、日语、韩语或俄语输入，prompt 会在发给 Claude 之前翻译成英文；Claude 的英文回复会以你的语言显示在屏幕上。

<p align="center"><img src="assets/demo.svg" alt="中文 prompt 以英文发给 Claude，英文回复显示成中文" width="880"></p>
<p align="center"><sub>流程示意</sub></p>

- **Claude 的上下文全程英文。** prompt 在进入会话前就被替换，对话记录、会话记忆、输入历史里存的都是英文。回复的翻译只改屏幕显示。
- **译文先检查再发送。** 有漏译、丢了路径或 URL、或者模型在评论而不是翻译，就指出问题重试一次。还不行就不发送，退回输入框并说明原因。需要一字不差的内容（文件名、引号里的界面文字和消息）保留原文，并附简短英文释义。
- **代码一个字节都不变。** prompt 和回复里的代码块都不会发给翻译模型，原样放回（`>` 引用里的代码块除外）。prompt 里的行内代码、路径、@引用和 URL 也会逐个核对。
- **支持任何 OpenAI 兼容的翻译服务。** 默认 DeepSeek `deepseek-flash`（prompt 翻译不到 1 秒），也可以换成 OpenAI、通义千问等任何支持 `/chat/completions` 的服务。

## 安装

在 Claude Code 里输入：

```
/plugin install cc-translate --marketplace shikaizhong-design/cc-translate
```

按 `y` 添加 marketplace，再选择安装范围（选 user 就在所有项目里生效）。也可以在终端里安装：

```bash
claude plugin install cc-translate --marketplace shikaizhong-design/cc-translate
```

需要 Claude Code 2.1.287 或更高版本（插件用到了 hooks 模块 API）。

## 配置

填上翻译服务的 API key，在插件选项里填或者用环境变量都可以：

```
/plugin configure cc-translate@cc-translate
```

```bash
export CC_TRANSLATE_API_KEY="sk-..."   # api_key 选项为空时使用
```

然后运行 `/translate config` 查看当前生效的配置。

| 选项 | 默认值 | 说明 |
|---|---|---|
| `lang` | `Simplified Chinese` | 你的语言：`Simplified Chinese`（简体中文）、`Traditional Chinese`（繁体中文）、`Japanese`（日语）、`Korean`（韩语）、`Russian`（俄语）。回复和插件自己的提示都用这种语言。 |
| `base_url` | `https://api.deepseek.com` | 任何 OpenAI 兼容接口，填 `/chat/completions` 前面的部分。 |
| `model` | `deepseek-flash` | 按下回车时用它翻译，建议选快的。更强的模型错误明显更少。 |
| `quality_model` | （空） | 同一服务里更好、更慢的模型，用在不需要你等的地方：回复、提前翻译的草稿、prompt 的第二次尝试。留空则全部用 `model`。 |
| `ahead` | `false` | 打字停顿时就先翻译草稿，按回车时往往不用等。开启后，**还没发送的草稿也会发给翻译服务**，请求次数也会变多。 |
| `api_key` | （空） | 存在系统安全存储里。为空时读取 `CC_TRANSLATE_API_KEY`。 |
| `extra_body` | `{"thinking":{"type":"disabled"}}` | 合并进每次请求的 JSON。默认值用来关闭 DeepSeek 的 thinking。换成不接受未知字段的服务商时设为 `{}`。值为 `null` 表示删掉该字段，例如模型不接受 temperature 时填 `{"temperature":null}`。 |
| `context` | `true` | 每次把最近几条对话（只有文字，已截短）一起发给翻译器，让它知道「那个」指什么。关掉后只发 prompt 本身。 |
| `enabled` | `true` | 默认开关状态。`/translate on` 和 `/translate off` 会覆盖它，并且会被记住。 |

### 其他服务商

| 服务商 | `base_url` | `extra_body` |
|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `{"thinking":{"type":"disabled"}}` |
| OpenAI | `https://api.openai.com/v1` | `{}` |
| Anthropic | `https://api.anthropic.com/v1` | `{"temperature":null,"output_config":{"effort":"low"}}` |

`model` 填该服务提供的模型名。用 Anthropic 时，我们实测又快又好的组合是：`model` 填 `claude-haiku-5-5`（每条约 1 秒），`quality_model` 填 `claude-sonnet-5-6`，并打开 `ahead`。想要错误最少，就把 `model` 也设成 `claude-sonnet-5-6`（每条约 1.4 秒）。

### 术语表

想固定某些术语的译法，可以创建 `~/.config/cc-translate/glossary.json`：

```json
{ "算子": "operator", "张量": "tensor" }
```

输入和输出两个方向都会用到。最值得写进去的是人名、产品名和项目名。改完后运行 `/translate reload`。

## 命令

| 命令 | 作用 |
|---|---|
| `/translate on` / `off` | 打开或关闭翻译（跨会话记住），状态栏会显示当前状态。若 `~/.config/cc-translate/enabled.json` 存在则以文件为准，状态栏也不再显示——删掉文件即可交还控制权。 |
| `/translate retry` | 重新翻译之前失败的回复。 |
| `/translate reload` | 重新加载术语表并重新翻译。 |
| `/translate config` | 显示当前生效的配置，不会显示 API key 本身。 |
| `/translate` | 一行状态摘要。 |

## 工作原理

| 方向 | Hook | 行为 |
|---|---|---|
| 输入 | `prompt.submit` | 你输入的 prompt 如果含非拉丁字母，会被翻译成英文、检查后替换原文。`/命令` 和 `!shell` 行不处理。 |
| 输出 | `ui.render` 的 `AssistantMessage` | 回复块停止变化约 1.2 秒后，去掉代码块整块翻译一次，再以你的语言显示。超过约 6000 字符的回复按段落切开。翻译失败的部分保留英文，并弹出提示说明原因。 |

## 开发

```bash
git clone https://github.com/shikaizhong-design/cc-translate
claude --plugin-dir ./cc-translate     # 直接从文件夹运行
claude plugin test ./cc-translate      # 跑测试
claude plugin validate ./cc-translate
```

- `hooks/register.ts`：注册各个 hook。
- `hooks/translator.ts`：调用翻译服务。
- `hooks/text.ts`：纯文本逻辑。
- `hooks/i18n.ts`：插件自己的提示文案。

## 许可证

[MIT](LICENSE)
