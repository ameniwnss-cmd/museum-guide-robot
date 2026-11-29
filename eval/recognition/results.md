# Artwork recognition

A visitor photographs a painting and the robot names it. Each photo is turned into an embedding and compared with embeddings of the 71 two-dimensional works that have a public-domain or openly licensed image on Wikimedia Commons; the nearest one wins if it is similar enough.

Real visitor photos are not available, so test photos are generated from the reference images in six ways: cropped and tilted, shot at an angle, with glare, in dim light with heavy compression, blurred, and small on a wall inside a frame. 426 test photos come from the collection and 108 from 18 famous paintings that hang elsewhere, several by the same artists. The acceptance threshold for each model is set on a separate calibration set (different random distortions) so that 95% of correct matches clear it, and the deployed model is the one with the best calibration accuracy.

## Finding the right work

| Model                   | Top-1 | Top-5  | crop  | angle | glare  | dim    | blur   | wall  | Time per photo |
| ----------------------- | ----- | ------ | ----- | ----- | ------ | ------ | ------ | ----- | -------------- |
| difference hash         | 75.6% | 79.3%  | 54.9% | 94.4% | 100.0% | 100.0% | 100.0% | 4.2%  | 6 ms           |
| clip-vit-base-patch32   | 96.2% | 100.0% | 98.6% | 97.2% | 98.6%  | 100.0% | 98.6%  | 84.5% | 255 ms         |
| dinov2-small (deployed) | 96.5% | 100.0% | 95.8% | 97.2% | 98.6%  | 97.2%  | 97.2%  | 93.0% | 771 ms         |

## Knowing when a painting is not here

| Model                 | Threshold | Recognised | Wrong work named | Turned away | Outside paintings turned away |
| --------------------- | --------- | ---------- | ---------------- | ----------- | ----------------------------- |
| difference hash       | 0.227     | 72.5%      | 5.6%             | 21.8%       | 80.6%                         |
| clip-vit-base-patch32 | 0.809     | 90.1%      | 2.3%             | 7.5%        | 89.8%                         |
| dinov2-small          | 0.787     | 89.9%      | 2.3%             | 7.7%        | 98.1%                         |

Outside paintings the deployed model still accepted: Bathers at Asnières.

## Most common mix-ups (deployed model)

- Waterloo Bridge, Sunlight Effect → Waterloo Bridge, Gray Weather (5)
- Vétheuil → Vétheuil (4)
- Stack of Wheat (Thaw, Sunset) → Stack of Wheat (Snow Effect, Overcast Day) (2)
- Stack of Wheat (Thaw, Sunset) → Stacks of Wheat (Sunset, Snow Effect) (2)
- Branch of the Seine near Giverny (Mist) → Houses of Parliament, London (1)

The difference hash compares coarse brightness patterns and is the non-learned baseline. Sculptures and ceramics are not covered: recognising a three-dimensional object from any side is a different problem, and nine works without a suitable image are left out.
