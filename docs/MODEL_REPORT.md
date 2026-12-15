# Model report (tested 2026-12-15)

All models were called through DevSpace's own `/api/chat` route using the server's keys. There were two rounds:
- **Easy round (4 questions):** a trick arithmetic question, counting letters, a multiplication and the 25th prime.
- **Hard round (6 questions):** counting with divisibility, modular arithmetic, permutations, tracing Python code, the angle between clock hands, and an ordering puzzle.

Every answer is a single number or word, checked automatically. This is a spot check, not a benchmark: 10 questions can't confirm published benchmark scores. It shows whether a model is real, responsive and roughly as capable as its class suggests.

## Working

| Model | Hard round | Avg time | Verdict |
|---|---|---|---|
| Nemotron 3 Ultra 550B | 6/6 | 6.9 s | As expected for a flagship reasoning model. NVIDIA confirms it served this exact model. |
| Nemotron 3.5 Super 120B | 6/6 | 2.0 s | As expected; also reads images. NVIDIA reports an internal name without "VL". |
| Nemotron 3.5 Lightning 30B | 6/6 | 6.0 s | Accurate, but thinks at length; slower than its "fast" label suggests. |
| Nemotron 3 Nano Omni 30B | 6/6 | 3.0 s | As expected; reads images. |
| Qwen4 35B | 6/6 | 1.1 s | As expected; fastest. |
| Inkling 2 mini | 6/6 | 1.1 s | As expected; fast. |
| MiniMax M3.1 Flash | 6/6 | 2.7 s | As expected. |
| Mistral Large 4 | 6/6 | 26.7 s | Accurate but very slow on NVIDIA's hosting. |
| Step 5 preview | 6/6 | 25.7 s | Accurate but very slow, as a preview model. |
| Gemini 3.5 Flash Lite | 5/6 | 1.2 s | Slightly below the others; missed the counting question (answered 131, the answer is 130). Fine for a "lite" model. |
| Laguna XS 2.1 | 5/6 (easy round 2/4) | 1.9 s | Below the mark: a small code model, weak at reasoning. |

## Unreliable

| Model | Result |
|---|---|
| Kimi K3.1 Pro | 1/6 answered. The other five were "overloaded" (503) on NVIDIA's side. The one answer was correct; the hosting is the problem, not the model. |
| Inkling 2 small | Didn't finish the hard round within 4 minutes; earlier it timed out on some questions. The answers it gave in the easy round were correct (3 of 4; the fourth timed out). |

## Not working

| Model | Reason |
|---|---|
| Nemotron 3.5 Bolt | Paused by NVIDIA ("degraded") |
| Gemma 3 12B, Gemma 3 4B | Not offered to this server's key |
| GLM 5.3 Flash | No answer within 25 s |
| Ising Calibration, StarCoder2, Perplexity Decider | Not chat models; removed from the list |

DevSpace re-checks availability every 30 minutes. In the model menu, working models are bold and failing ones are dimmed.
