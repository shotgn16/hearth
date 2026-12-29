# AI on your phone (offline)

[← Documentation](../README.md#documentation)

The Hearth app for Android, iPhone and iPad can download AI models and run them on the phone itself. Once a model is downloaded it needs no internet, and your figures aren't sent to an AI company. Use it as a backup for [Ollama](local-ai.md), or instead of it.

It works in the **Hearth app** (1.7 or newer, with Hearth itself on 1.7 or newer), not in a browser or inside the Home Assistant app. If Hearth is a Home Assistant add-on, set a port on its **Configuration → Network** page first (e.g. 8484), then [connect the app](install/phones-and-tablets.md#connect-the-app-to-your-hearth).

## Getting a model

<img src="images/phone-ai-models.jpg" alt="The AI models screen" width="260">

1. Open the Hearth app on Wi-Fi, tap your initial (top right) → **AI models**. (Also in **Settings → Local AI**, and on the app's connect screen.)
2. Download the one marked **Best for this phone**. It's put to use when it's ready.
3. Tap **Try it** to see how fast it runs.

There are two kinds, and the app runs both:

| | Google AI Edge | GGUF |
|---|---|---|
| The same models as | Google AI Edge Gallery | PocketPal, LM Studio, Ollama |
| File type | `.litertlm` | `.gguf` |
| Runs on (Android) | graphics chip, or processor | processor |
| Runs on (iPhone, iPad) | graphics chip, or processor | graphics chip, or processor |

**Find more models** searches Hugging Face for thousands of others. Anyone can publish there, so prefer names you recognise. **Import a file** brings in a `.gguf` or `.litertlm` file already saved on the phone.

| Phone memory | Good choices |
|---|---|
| 4 GB | Qwen3 0.6B, Qwen3.5 0.8B: fine for trying it out |
| 6 GB | Qwen3.5 2B, LFM3 1.7B, SmolLM3 3B |
| 8 GB | Gemma 4 E2B, Qwen3.5 4B |
| 12 GB or more | Gemma 4 E4B |

**Small models make mistakes, especially with sums.** Hearth gives them real figures to work from, but check anything that matters on Hearth's own screens. Use the largest model your phone runs comfortably.

Downloads carry on in the background and are checked before use. On an iPhone, don't swipe Hearth away until the download finishes.

## When Hearth uses it

Choose on the AI models screen:

- **When Ollama isn't available** (the default): Ollama answers if it's on and has your chosen model; otherwise the phone does.
- **Always, on this phone**
- **Never**

The phone's model can answer Ask Hearth, search in plain English, budget suggestions, "Ask AI what to cut", event estimates, reviews you ask for, workflows from a sentence and **Categorise leftovers now** (12 at a time). Suggestions still wait for you to tap **Confirm**.

Reading receipt photos, quick notes, email receipts and overnight jobs (filing new payments, the monthly review, the Monday check-in) still need Ollama.

Keep Hearth on the screen while it writes. iPhones pause AI work when you switch apps.

## Away from home, or with no signal

(If you use [Hearth on this phone](on-this-phone.md), everything is already there. This is for when you connect to a server.)

Hearth's data is on your server, so without a connection to it the phone can't see your money. Switch on **Keep a summary on this phone** (AI models) and Hearth leaves a short summary there each time you open it: balances, this month's spending by category, budgets, goals, bills, upcoming events and the forecast.

When Hearth can't be reached, the app offers **Ask offline**. Answers come from the phone's model and that summary, and the screen shows when the summary was saved. Offline chats aren't kept, and nothing in Hearth can be changed from there.

The summary is off by default. It's encrypted on the phone, left out of phone backups, and deleted when you sign out, remove that Hearth from the app, or switch it off.

## Models inside PocketPal or AI Edge Gallery

Phones don't let one app read another's files, so models you have there need downloading again in Hearth. On **Android** there's another way: PocketPal can share the model it has loaded.

1. In PocketPal, load a model. In its settings turn on **Local API server** and turn off **Auto Offload/Load**. (In the store version this is part of PocketPal Plus; the version on its GitHub page includes it.)
2. In Hearth, **AI models → Use PocketPal's model**.

Both apps are on the phone, so this works offline too. iPhones pause PocketPal as soon as you leave it, so it can't work there.

## If something's wrong

| Problem | Fix |
|---|---|
| A model closes Hearth, or writes nonsense | **AI models → How models run → Run on → Processor only**, or a smaller model |
| It's slow | A smaller model |
| "Too much for this model to hold at once" | **How models run → Conversation memory → Medium** or more |
| It doesn't look things up | That needs a conversation memory of Medium (8,192) or more. Below that, answers come from a summary |
| "This version of the Hearth app can't run AI models" | Update the phone app |
| A Google model asks for an account | Tap Download and follow the steps: accept the licence on Hugging Face, then add a free access token |

Next: [Privacy, security and backups](privacy-and-security.md)
