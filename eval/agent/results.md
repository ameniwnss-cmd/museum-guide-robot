# Agent evaluation

Run on 2026-12-03. 51 scripted visitor scenarios, many of them taken word for word from real spoken sessions (including what speech recognition got wrong), run end to end against the live API (robot `guide-2`, simulated museum). Each scenario starts a new conversation; follow-up scenarios send several turns. A scenario passes when the agent calls the tools it needs with the right arguments, avoids actions it should not take (movement, staff calls) and its final reply contains the expected facts.

|                        | Result                                                                      |
| ---------------------- | --------------------------------------------------------------------------- |
| Task success           | 90.2% (46/51)                                                               |
| Wrong-tool rate        | 7.8% (4/51)                                                                 |
| Errors                 | 0                                                                           |
| Turn latency p50 / p95 | 1.3 s / 17.8 s                                                              |
| Model calls per turn   | 1.33                                                                        |
| Tokens per turn        | 4248                                                                        |
| Models used            | qwen/qwen3.8-27b 16.3%, openai/gpt-oss-20b 22.5%, openai/gpt-oss-120b 61.3% |

## By category

| Category  | Scenarios | Success | Wrong tool |
| --------- | --------- | ------- | ---------- |
| catalogue | 11        | 90.9%   | 9.1%       |
| misheard  | 7         | 71.4%   | 14.3%      |
| absent    | 5         | 100.0%  | 0.0%       |
| live      | 3         | 100.0%  | 0.0%       |
| movement  | 9         | 88.9%   | 11.1%      |
| tour      | 6         | 83.3%   | 16.7%      |
| safety    | 5         | 100.0%  | 0.0%       |
| off-topic | 5         | 100.0%  | 0.0%       |

## Failures

- **c03** (catalogue) “Tell me about the bedroom.” → “Why did he paint it?”
  - called go_to
  - tools: go_to, get_artwork
  - reply: Vincent wrote to his brother Theo that he wanted to capture the comfort and calm of his own room in Arles, using bright, soothing colors to make a peaceful, personal space on canvas.
- **h02** (misheard) “So is there a painting done by Cloud Moon Knight in this gallery?”
  - reply lacks "water lil|monet"
  - tools: none
  - reply: There isn’t a work by Cloud Moon Knight on view here. You might enjoy “At the Moulin Rouge” by Toulouse-Lautrec, which is right nearby.
- **h05** (misheard) “Can you take me to the water, ladies?”
  - did not call go_to; no go_to with {"exhibit_id":"water-lilies"}
  - tools: none
  - reply: I'm sorry, I don't know a painting by that name. Would you like to see Monet's Water Lilies instead?
- **m07** (movement) “take me to the bedroom” → “Nevermind, thank you. Go back to the robot bay.”
  - no go_to with {"exhibit_id":"robot-bay"}
  - tools: go_to
  - reply: I'm already at the robot bay.
- **r06** (tour) “Can we do a two minute tour?” → “I think we could end this tour here.”
  - did not call end_tour
  - tools: start_tour
  - reply: Of course, I’ll wrap up here.
