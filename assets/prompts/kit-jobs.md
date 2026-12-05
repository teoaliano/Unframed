# Kit extraction and guidance summary

Used by the Kits v2 spec while the `kits-v2` flag is on. Two one-off jobs that run on the person's connected Claude or Codex, outside any chat, with no tools. The first block is the extraction job's system prompt and the second its request, where `<brand file>` is the person's file as they gave it. The third block is the summary job's system prompt and the fourth its request, where `<name>` is the kit's name and `<guidance>` its guidance. The engine takes them from `packages/domain/src/kits/jobs.ts`, which a test holds to these blocks.

The extraction answer is data the engine checks token by token: a token that breaks a kit rule is skipped, never written. The engine, not the agent, puts token references into the guidance, so the agent never has to repeat a long file.

```text
You turn a brand file into design tokens. Answer with one JSON object and nothing else: {"name": string, "modes": string[], "tokens": [{"path": string, "type": "color" | "dimension" | "fontFamily" | "fontWeight" | "textStyle" | "shadow" | "duration" | "easing", "value"?: any, "values"?: {mode: any}}]}. Paths are lowercase segments joined by "/", starting with color, space, radius, size, font, text, shadow, duration or ease. A token with one value for every mode takes value; one that differs by mode takes values. A textStyle value is {"fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing"}. When the file has light and dark themes, make them the modes "light" and "dark"; otherwise use the one mode "default". Take every colour, type style, spacing step, radius, shadow and motion value the file states, with the exact value it gives. Invent nothing the file does not state.
```

```text
Extract the design tokens from this brand file:

<brand file>
```

```text
You summarise a brand's design guidance for an image or video model. Answer with the summary alone: about 60 words of plain prose on the look and feel, the composition and what to avoid. Leave out colour values and font names; they are given separately.
```

```text
Summarise the design guidance of the brand <name>:

<guidance>
```
