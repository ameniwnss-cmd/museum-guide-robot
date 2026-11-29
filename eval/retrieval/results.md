# Retrieval evaluation

191 questions: 80 describe a work without naming it, 51 ask about a work or artist by name, 30 are short, casual visitor phrasings that avoid the catalogue's wording, and 30 ask about works that are not in these galleries. A question counts as answered when one of its expected works is found; series paintings with shared descriptions accept any work of the series.

The described and fact questions were written while reading the catalogue text, so they share more words with it than real visitors would; the vague column is the better guide to behaviour with the public.

## Finding the right work

| Mode     | Hit@1 | Recall@5 | MRR@10 | Hit@1, vague | Recall@5, vague | p50 latency | p95 latency |
| -------- | ----- | -------- | ------ | ------------ | --------------- | ----------- | ----------- |
| keyword  | 80.1% | 93.2%    | 0.853  | 50.0%        | 73.3%           | 6 ms        | 25 ms       |
| vector   | 91.9% | 98.1%    | 0.946  | 83.3%        | 93.3%           | 74 ms       | 140 ms      |
| hybrid   | 86.3% | 97.5%    | 0.911  | 66.7%        | 90.0%           | 9 ms        | 27 ms       |
| reranked | 98.1% | 99.4%    | 0.987  | 90.0%        | 96.7%           | 271 ms      | 1393 ms     |

- **keyword**: PostgreSQL full-text search
- **vector**: `bge-small-en-v1.5` embeddings in pgvector
- **hybrid**: both, merged with reciprocal rank fusion
- **reranked**: hybrid top 12, re-scored by the `ms-marco-MiniLM-L-6-v2` cross-encoder

## Knowing when the answer is not here

With the reranked pipeline, a question is declined when the best passage scores below 0.

|                                                 | Rate           |
| ----------------------------------------------- | -------------- |
| Questions about absent works correctly declined | 96.7% (29/30)  |
| Questions about present works wrongly declined  | 11.2% (18/161) |

Of the 18 wrongly declined questions, 18 are vague phrasings and 15 still have the right work ranked first. The cross-encoder orders passages well but gives casual phrasings low absolute scores: a correctly answered question scores as low as -10.44, while an absent work scores as high as 2.02 when its name appears inside another work's description. No single threshold separates the two, so the agent is not given the score: it reads the passages, each marked with whether the work is on view, and decides.

## Reranked misses at rank 1

| Question                                     | Expected     | Rank      |
| -------------------------------------------- | ------------ | --------- |
| the famous one made entirely of tiny dots    | 27992, 61616 | not found |
| the lady doing her makeup, all pink and blue | 11723        | 2         |
| the night club with the green-faced woman    | 61128        | 3         |
