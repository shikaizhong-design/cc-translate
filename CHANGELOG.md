# Changelog

## 0.6.0 (fork)

Faster, without giving up quality where you do not wait for it.

- New `quality_model` option: a better, slower model for replies, for drafts translated ahead and for the second try of a prompt, while `model` answers when you press Enter.
- New `ahead` option (off by default): the draft is translated when you pause, so Enter often does not wait at all. Unsent drafts go to the translator when it is on.
- A reply is translated the moment it is finished. It used to wait 1.2 seconds first.
- Long replies are cut into smaller parts that are translated side by side.
- Twelve more examples for prompts, for small models: requests that read like statements, who "I" and "you" are, dictation errors, Cantonese.
- A reply part that hits HTTP 429, HTTP 5xx or an empty answer gets one more try.
- Names such as `_已核` and amounts such as `45万 (450k)` no longer count as untranslated text.

## 0.5.0 (fork)

- Prompts are translated with the last few messages of the conversation as context, so short replies, pronouns and dictation errors come out right. New `context` option to turn it off.
- Paths, URLs, @mentions, inline code and `[Image #1]` style markers in a prompt are checked and must come back unchanged. Paths and mentions with non-English names now work instead of being rewritten or refused. Fenced code in prompts is no longer sent to the translator.
- Quoted text that has to be used word for word (a UI label, an error message, a message to send) stays in the original, with an English gloss.
- An answer that comments on the prompt instead of translating it is caught, retried once and never sent.
- Rewritten prompts for both directions. Replies read much less like a literal translation.
- HTTP 429, HTTP 5xx and empty answers get one retry.
- `extra_body`: a `null` value removes a field. Newer Claude models refuse `temperature` and need `{"temperature":null}`.
- A prompt that starts with a file path is translated; it used to be taken for a slash command.
- The status line stays empty while the external toggle file is in charge.

## 0.4.0 (fork)

First release of the shikaizhong-design fork, on top of upstream 0.3.2.

- Instruction-hijack resistance: source text is wrapped in `<text>` tags with few-shot example pairs in both directions, so the translator model no longer obeys instructions embedded in the text instead of translating it.
- Mostly-English passthrough: text whose CJK share is below 15% is sent untranslated, protecting mixed documents (e.g. English specs quoting verbatim Chinese evidence) from round-trip rewriting.
- External toggle file: `~/.config/cc-translate/enabled.json` overrides `/translate on|off` and the configured default, re-read at most every 2 seconds, so running sessions hot-switch without a restart.
- Ships `orca-toggle/`, a status-bar switch plugin for Orca that writes the toggle file on click.
- Documents Anthropic's OpenAI-compatible endpoint (`https://api.anthropic.com/v1` with `claude-haiku-4-5`) as a tested translator backend.

## 0.3.2

- Windows: the glossary is now found through `USERPROFILE` when `HOME` is not set, at `C:\Users\<you>\.config\cc-translate\glossary.json`.
- Windows line endings (`\r\n`) are tested: code blocks are found and come back byte for byte.
- CI runs on Linux, Windows and macOS.
- Added a Korean README and a Korean demo.

## 0.3.1

- Each reply block is now translated on its own timer, so the blocks of a long reply are translated side by side instead of one after another.
- The timeout timer is cancelled as soon as the translator answers.
- `/translate off` now holds after a plugin reload instead of reverting to on until the next session.
- Japanese, Korean, Russian and Traditional Chinese were tested against DeepSeek.
- Added a Chinese README, a demo, and CI that runs the tests on every push.

## 0.3.0

First public release.

- Supports Simplified Chinese, Traditional Chinese, Japanese, Korean and Russian. `lang` is now a picker. The plugin's own messages follow the chosen language.
- Works with any OpenAI-compatible translator through `base_url`, `model`, `api_key` (kept in secure storage) and `extra_body`. DeepSeek `deepseek-flash` stays the default.
- Translates a reply in one request. Fenced code blocks are taken out before translating and put back byte for byte. Replies over about 6000 characters are cut at paragraph breaks, and a part that fails stays in English with a toast that says why.
- Sends the whole prompt to the model. A prompt is refused only if non-English text remains after one strict retry.
- Refuses a prompt that mentions a file whose path is not in English, because translating the path would break the reference.
- Adds `/translate retry` and `/translate config`.
- Turns DeepSeek's thinking off by default, so prompts translate in under a second.
