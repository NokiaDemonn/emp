# Prompt Coach in EMP

Open **Settings → Threads**. Prompt Coach and Web research are independent preferences on this device.

| Mode | What happens |
| --- | --- |
| Off | Hides Review and skips the reviewer. |
| Suggest (default) | Click **Review** for one proposed edit, an optional question or a reason to keep your wording. Click **Why?** to see the explanation and any source. |
| Auto | Pausing for 700 ms starts an online review. EMP can append one short term in parentheses while keeping the words you wrote. Other edits need **Apply**. **Undo** restores the previous draft until you edit or leave it. |

Use **New thread**, an idle chat or **Suki**. Finish dictation before reviewing. **Keep mine** dismisses an edit. **Send original** immediately uses your unchanged draft. Only Send or the usual keyboard shortcut can start a turn. If you send during a background check, EMP waits up to 800 ms, then uses the visible draft once. Sending before the pause, or while a manual review is unfinished, uses what you have typed.

## Try it

- “Film a close-up of a watch.” A close-up specifies framing. A reviewer can keep it without choosing a lens for you.
- “Keep the watch sharp with a blurry background.” Look for *shallow depth of field* and its explanation.
- “Show the page slowly appearing from transparent to fully visible.” A useful term is *fade-in*.
- “Explain the problem in 3 bullets. Do not edit the code.” The quantity and the restriction should survive intact.

## Research and privacy

**Review** uses the web preference. **Off** skips search. **When useful** (default) asks for research if a product, technique or changing fact affects the wording. **Always check** attempts a lookup for every explicit review. If a safe topic or usable source is unavailable, the original stays in place. Automatic reviews skip search. After an automatic addition, use **Undo**, then **Review** to check the original with sources.

Pi sends the current draft to ChatGPT, even with web research off. Codex receives a short topic for web research. A follow-up Pi request uses the draft and retrieved evidence. This uses your existing account and can count toward its limits. No new API key or dictionary is needed. A web check can take tens of seconds. Dismissing a result prevents it from changing your draft. A request already submitted to a provider may finish.

EMP does not attach your chat history, files, project path or chosen agent to the review. It skips attachments, commands, many code and credential patterns, and very short or long drafts. The filters and the model can miss sensitive information or misinterpret a term. **Turn the coach off before typing confidential material.** Review the wording and check the linked page when accuracy matters.

If review is unavailable, check the Pi sign-in to ChatGPT. Research also needs Codex with web search. You can keep chatting either way.
