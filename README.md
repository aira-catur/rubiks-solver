# rubiks-solver

A two-phase (Kociemba) Rubik's Cube solver built for the make.fun bounty
[rubiks-cube-solver-01-run-20261129](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129).

![make.fun bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)
![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/aira-catur/rubiks-solver/rank.svg)
![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/aira-catur/rubiks-solver/reward.svg)

`main.ts` answers a set of 10 scrambled 3x3x3 cubes (facelet strings in
Kociemba's order) with short half-turn-metric solutions. It is a single
dependency-free Node program; all move and pruning tables are generated at
startup from the six basic turns.

How it works:

- Coordinates: corner twist, edge flip and slice position for phase 1;
  corner permutation, UD-edge permutation and slice permutation for phase 2.
  Pruning tables are breadth-first distances over the coordinate products.
- A greedy two-phase pass (minimal phase 1, then minimal phase 2) produces a
  first solution; an improvement loop then retries with a strictly smaller
  total-length target across increasing phase-1 depths.
- Every cube is also solved through its inverse, and the shorter of the two
  directions wins.
- The search is budgeted by node counts, never by the clock, so two runs of
  the program on the same set produce byte-identical output.
