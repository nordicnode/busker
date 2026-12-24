<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/wordmark-dark.png">
    <img src=".github/assets/wordmark-light.png" alt="busker" width="360">
  </picture>
</p>

<p align="center"><strong>A free AI coding agent for your terminal, paid for by sponsors.</strong></p>

<p align="center">
  <img alt="status" src="https://img.shields.io/badge/status-pre--alpha-F2A93B?style=flat-square&labelColor=111114">
  <img alt="price" src="https://img.shields.io/badge/price-free-FAF7F0?style=flat-square&labelColor=111114">
</p>

---

<sub>Busker is an independent tool for Godot projects. It is not affiliated with, endorsed by, or sponsored by the Godot project or the Godot Foundation. Godot is a trademark of its respective owner.</sub>

A busker plays for free and the crowd pays. Same idea here.

Busker reads your project, edits files, runs commands when you say so, and
works through multi-step tasks. It's built on OpenCode and tuned for Godot
first. You don't pay for it. One labelled sponsor line above your prompt does.

```text
 Sponsored · Acme Cloud: game servers in one click            acme.dev
 > add a save/load system to my Godot project
   Reading project.godot, scenes/, autoload/ ...
```

## What you get

- **Free.** Bring your own key and there's no cap from us. Without one, you
  get free promo models, plus paid models once sponsors have actually paid
  for them.
- **Your code stays on your machine.** Sponsors never see your code, prompts,
  file names or repo. Ads are picked from coarse local tags like
  `lang:gdscript`, and that's all.
- **Ads never touch the answers.** The sponsor line sits outside the model's
  output. The model doesn't write, pick or mention ads.
- **Open books.** `busker usage` shows today's sponsor-funded budget, your
  share and what your last request cost. A public page will list every dollar
  in and out.
- **Godot first.** Detects Godot projects and ships a GDScript pack. Other
  languages work too.

## Bring your own key

Set any of these and Busker talks to the provider directly. Your key is never
sent to us.

`OPENAI_API_KEY` · `GOOGLE_API_KEY` (Gemini) · `OPENROUTER_API_KEY` ·
`ANTHROPIC_API_KEY` · `DEEPSEEK_API_KEY` · `NVIDIA_API_KEY` (NVIDIA NIM)

`busker doctor` shows which ones it found (names only, never the values).

## Free models

With a free OpenRouter key (`OPENROUTER_API_KEY`) or NVIDIA key
(`NVIDIA_API_KEY`, from build.nvidia.com), the model picker gets two extra
groups: **OpenRouter (free models)** and **NVIDIA NIM (free models)**. The
list updates itself: Busker checks a small published list of free models
that call tools (refreshed nightly) at most every 6 hours, and works offline
from the last copy or the one it shipped with. Your key goes straight to
OpenRouter or NVIDIA; Busker never sees it and doesn't pay for or relay these
calls.

Labels in the picker:

- **Free**: $0 per token on that provider.
- **Stealth**: an unreleased model under a code name. **The provider may log
  your prompts and code and use them for training.** Busker warns you the
  first time you use one. Hide them with `busker config block-stealth on`
  (or `BUSKER_BLOCK_STEALTH=1`).
- **Leaving soon (date)**: the provider has said when it goes away.

Good to know:

- **Free models come and go without notice.** If one disappears mid-session,
  Busker switches to the next free model on the same provider, tells you, and
  refreshes the list.
- **There are request limits.** OpenRouter caps free-model requests per
  minute and per day, and the daily cap depends on your account (see
  OpenRouter's limits page). NVIDIA rate-limits its hosted API too.
- **NVIDIA's hosted API is meant for trying models out**, not production
  use. Check NVIDIA's terms before you rely on it.
- `BUSKER_FREE_MODELS=0` turns the whole feature off.

## Status

Pre-alpha, not ready to install yet. The agent runs end to end with your own
key. Sign-in, the sponsor line and the free budget are built but switched off
until beta. Watch the repo if you want in.

If you want to poke at it anyway (Node 22+ and Bun):

```sh
cd cli/upstream && bun install --filter @opencode/cli && cd ..
node bin/busker.js prewarm     # one-time setup, takes a few minutes
node bin/busker.js run "explain this project"
```

## Sponsors

One clean line in a developer's terminal while they build. Targeting is by
language and framework only: no tracking, no code access. It's flat
sponsor-of-the-week support, not pay-per-impression, because a local
client can't honestly prove impressions. Details will come with the site.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

---

<p align="center">
  <img src=".github/assets/icon.png" alt="" width="48"><br>
  <sub>Busker · free to use, paid by the crowd</sub>
</p>
